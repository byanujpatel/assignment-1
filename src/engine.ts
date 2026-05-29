import {
  FillInfo,
  MarginInfo,
  PlaceOrderResponse,
  BalanceResponse,
  PositionInfo,
  PositionsResponse,
  OrderBookEntry,
  OrderBookResponse,
  LiquidationInfo,
  PaymentInfo,
  ADLEvent,
} from "./types.js";

interface UserState {
  balance: number;
  realizedPnl: number;
}

interface PositionState {
  side: "long" | "short";
  quantity: number;
  averageEntryPrice: number;
  margin: number;
  leverage: number;
}

interface BookEntry {
  orderId: string;
  userId: string;
  price: number;
  quantity: number;
  leverage: number;
  createdAt: number;
}

interface OrderState {
  orderId: string;
  userId: string;
  symbol: string;
  side: "long" | "short";
  type: "market" | "limit";
  price: number;
  quantity: number;
  leverage: number;
  status: string;
  filledQuantity: number;
  cancelledQuantity: number;
  createdAt: number;
}

const MAINTENANCE_MARGIN_RATE = 0.005;

export class PerpetualEngine {
  private users: Map<string, UserState> = new Map();
  private positions: Map<string, PositionState> = new Map();
  private orders: Map<string, OrderState> = new Map();
  private bids: Map<string, BookEntry[]> = new Map();
  private asks: Map<string, BookEntry[]> = new Map();
  private markPrices: Map<string, number> = new Map();
  private insuranceFund: Map<string, number> = new Map();
  private adlEvents: ADLEvent[] = [];
  private orderCounter = 0;

  reset(): void {
    this.users.clear();
    this.positions.clear();
    this.orders.clear();
    this.bids.clear();
    this.asks.clear();
    this.markPrices.clear();
    this.insuranceFund.clear();
    this.adlEvents = [];
    this.orderCounter = 0;
  }

  createUser(userId: string, initialBalance: number): void {
    this.users.set(userId, { balance: initialBalance, realizedPnl: 0 });
  }

  private posKey(userId: string, symbol: string): string {
    return `${userId}:${symbol}`;
  }

  private calcLiqPrice(
    side: string,
    entryPrice: number,
    leverage: number,
  ): number {
    if (side === "long") {
      return entryPrice * (1 - 1 / leverage + MAINTENANCE_MARGIN_RATE);
    }
    return entryPrice * (1 + 1 / leverage - MAINTENANCE_MARGIN_RATE);
  }

  private getMarkPrice(symbol: string): number {
    return this.markPrices.get(symbol) ?? 0;
  }

  private getLockedMargin(userId: string): number {
    let total = 0;
    for (const symbol of this.bids.keys()) {
      const entries = this.bids.get(symbol);
      if (entries) {
        for (const e of entries) {
          if (e.userId === userId) total += (e.price * e.quantity) / e.leverage;
        }
      }
    }
    for (const symbol of this.asks.keys()) {
      const entries = this.asks.get(symbol);
      if (entries) {
        for (const e of entries) {
          if (e.userId === userId) total += (e.price * e.quantity) / e.leverage;
        }
      }
    }
    return total;
  }

  getBalance(userId: string): BalanceResponse | null {
    const user = this.users.get(userId);
    if (!user) return null;
    const positions = this.getPositionList(userId);
    const lockedMargin = this.getLockedMargin(userId);
    const totalPositionMargin = positions.reduce((s, p) => s + p.margin, 0);
    const totalUnrealizedPnl = positions.reduce(
      (s, p) => s + p.unrealizedPnl,
      0,
    );
    return {
      userId,
      availableBalance: user.balance,
      lockedMargin,
      totalEquity:
        user.balance + lockedMargin + totalPositionMargin + totalUnrealizedPnl,
      realizedPnl: user.realizedPnl,
    };
  }

  private getPositionList(userId: string): PositionInfo[] {
    const result: PositionInfo[] = [];
    for (const [key, pos] of this.positions) {
      if (!key.startsWith(`${userId}:`)) continue;
      const symbol = key.split(":")[1];
      const markPrice = this.getMarkPrice(symbol);
      const unrealizedPnl =
        pos.side === "long"
          ? (markPrice - pos.averageEntryPrice) * pos.quantity
          : (pos.averageEntryPrice - markPrice) * pos.quantity;
      result.push({
        symbol,
        side: pos.side,
        quantity: pos.quantity,
        averageEntryPrice: pos.averageEntryPrice,
        margin: pos.margin,
        unrealizedPnl,
        liquidationPrice: this.calcLiqPrice(
          pos.side,
          pos.averageEntryPrice,
          pos.leverage,
        ),
      });
    }
    return result;
  }

  getPositions(userId: string): PositionsResponse | null {
    if (!this.users.has(userId)) return null;
    return {
      userId,
      positions: this.getPositionList(userId),
    };
  }

  getOrderBook(symbol: string): OrderBookResponse | null {
    const bids = this.bids.get(symbol) ?? [];
    const asks = this.asks.get(symbol) ?? [];
    return {
      symbol,
      bids: bids.map((e) => ({
        orderId: e.orderId,
        userId: e.userId,
        price: e.price,
        quantity: e.quantity,
      })),
      asks: asks.map((e) => ({
        orderId: e.orderId,
        userId: e.userId,
        price: e.price,
        quantity: e.quantity,
      })),
    };
  }

  private makeRejected(
    reason: string,
    remainingQuantity: number,
    cancelledQuantity: number,
  ): PlaceOrderResponse {
    return {
      orderId: "",
      status: "rejected",
      reason,
      fills: [],
      remainingQuantity,
      cancelledQuantity,
      margin: { locked: 0, used: 0, released: 0 },
    };
  }

  private executeLimitOrder(
    params: {
      userId: string;
      symbol: string;
      side: "long" | "short";
      type: "market" | "limit";
      price: number;
      quantity: number;
      postOnly?: boolean;
    },
    orderId: string,
    lock: number,
    user: UserState,
    leverage: number,
  ): PlaceOrderResponse {
    if (params.postOnly) {
      const wouldTake = this.wouldTakeLiquidity(
        params.side,
        params.symbol,
        params.price,
      );
      if (wouldTake) {
        user.balance += lock;
        return {
          orderId,
          status: "rejected",
          reason: "post-only would take liquidity",
          fills: [],
          remainingQuantity: 0,
          cancelledQuantity: params.quantity,
          margin: { locked: 0, used: 0, released: 0 },
        };
      }
    }

    const potentialFills = this.findMatches(
      params.side,
      params.symbol,
      params.quantity,
      params.price,
    );
    const executedFills: FillInfo[] = [];
    let totalUsed = 0;
    let remainingQty = params.quantity;

    for (const fill of potentialFills) {
      const fillQty = Math.min(remainingQty, fill.quantity);
      if (fillQty <= 0) break;

      const fillUsed = this.executeFill({
        userId: params.userId,
        symbol: params.symbol,
        side: params.side,
        fill,
        fillQty,
        leverage,
      });
      executedFills.push({
        price: fill.price,
        quantity: fillQty,
        makerOrderId: fill.orderId,
        makerUserId: fill.userId,
        takerUserId: params.userId,
      });
      remainingQty -= fillQty;
      totalUsed += fillUsed;
    }

    if (remainingQty > 0) {
      const book = params.side === "long" ? this.bids : this.asks;
      if (!book.has(params.symbol)) {
        book.set(params.symbol, []);
      }
      const entries = book.get(params.symbol)!;
      entries.push({
        orderId,
        userId: params.userId,
        price: params.price,
        quantity: remainingQty,
        leverage,
        createdAt: Date.now(),
      });
      this.sortBook(book, params.symbol, params.side);
    }

    let status: string;
    if (executedFills.length > 0 && remainingQty === 0) {
      status = "filled";
    } else if (executedFills.length > 0 && remainingQty > 0) {
      status = "partially_filled";
    } else {
      status = "resting";
    }

    return {
      orderId,
      status,
      fills: executedFills,
      remainingQuantity: remainingQty,
      cancelledQuantity: 0,
      margin: { locked: lock, used: totalUsed, released: 0 },
    };
  }

  private wouldTakeLiquidity(
    side: string,
    symbol: string,
    price: number,
  ): boolean {
    if (side === "long") {
      const asks = this.asks.get(symbol) ?? [];
      return asks.length > 0 && asks[0].price <= price;
    }
    const bids = this.bids.get(symbol) ?? [];
    return bids.length > 0 && bids[0].price >= price;
  }

  private findMatches(
    takerSide: string,
    symbol: string,
    maxQuantity: number,
    limitPrice: number,
  ): {
    orderId: string;
    userId: string;
    price: number;
    quantity: number;
    leverage: number;
  }[] {
    const isBuy = takerSide === "long";
    const book = isBuy ? this.asks : this.bids;
    const entries = book.get(symbol) ?? [];
    const result: {
      orderId: string;
      userId: string;
      price: number;
      quantity: number;
      leverage: number;
    }[] = [];
    let remaining = maxQuantity;

    for (const entry of entries) {
      if (remaining <= 0) break;
      if (isBuy && limitPrice < Infinity && entry.price > limitPrice) break;
      if (!isBuy && limitPrice < Infinity && entry.price < limitPrice) break;

      const fillQty = Math.min(remaining, entry.quantity);
      result.push({
        orderId: entry.orderId,
        userId: entry.userId,
        price: entry.price,
        quantity: fillQty,
        leverage: entry.leverage,
      });
      remaining -= fillQty;
    }

    return result;
  }

  private executeFill(params: {
    userId: string;
    symbol: string;
    side: string;
    fill: {
      orderId: string;
      userId: string;
      price: number;
      quantity: number;
      leverage: number;
    };
    fillQty: number;
    leverage: number;
  }): number {
    const used = this.updatePosition(
      params.userId,
      params.symbol,
      params.side,
      params.fill.price,
      params.fillQty,
      params.leverage,
    );

    const makerSide = params.side === "long" ? "short" : "long";
    this.updatePosition(
      params.fill.userId,
      params.symbol,
      makerSide,
      params.fill.price,
      params.fillQty,
      params.fill.leverage,
    );

    this.removeFromBook(params.fill.orderId, params.fillQty, params.symbol);
    return used;
  }

  private removeFromBook(
    orderId: string,
    fillQty: number,
    symbol: string,
  ): void {
    for (const book of [this.bids, this.asks]) {
      const entries = book.get(symbol);
      if (!entries) continue;
      for (let i = 0; i < entries.length; i++) {
        if (entries[i].orderId === orderId) {
          entries[i].quantity -= fillQty;
          if (entries[i].quantity <= 0) {
            entries.splice(i, 1);
          }
          return;
        }
      }
    }
  }

  private estimateFillUsed(
    userId: string,
    symbol: string,
    side: string,
    price: number,
    quantity: number,
    leverage: number,
  ): number {
    const key = this.posKey(userId, symbol);
    const existing = this.positions.get(key);
    if (!existing) return (price * quantity) / leverage;
    if (existing.side === side) return (price * quantity) / leverage;
    if (quantity <= existing.quantity) return 0;
    const remainingQty = quantity - existing.quantity;
    return (price * remainingQty) / leverage;
  }

  private sortBook(
    book: Map<string, BookEntry[]>,
    symbol: string,
    side: string,
  ): void {
    const entries = book.get(symbol);
    if (!entries) return;
    if (side === "long") {
      entries.sort((a, b) => b.price - a.price || a.createdAt - b.createdAt);
    } else {
      entries.sort((a, b) => a.price - b.price || a.createdAt - b.createdAt);
    }
  }

  setMarkPrice(
    symbol: string,
    markPrice: number,
    runLiquidation: boolean,
  ): { symbol: string; markPrice: number; liquidations: LiquidationInfo[] } {
    this.markPrices.set(symbol, markPrice);
    const liquidations: LiquidationInfo[] = [];
    if (runLiquidation) {
      this.runLiquidations(symbol, liquidations);
    }
    return { symbol, markPrice, liquidations };
  }

  applyFunding(
    symbol: string,
    rate: number,
    runLiquidation: boolean,
  ): {
    symbol: string;
    rate: number;
    payments: PaymentInfo[];
    liquidations: LiquidationInfo[];
  } {
    const payments: PaymentInfo[] = [];
    for (const [key, pos] of this.positions) {
      if (!key.endsWith(`:${symbol}`)) continue;
      const userId = key.split(":")[0];
      const notional = pos.averageEntryPrice * pos.quantity;
      let amount: number;
      if (pos.side === "long") {
        amount = -notional * rate;
      } else {
        amount = notional * rate;
      }
      const user = this.users.get(userId);
      if (user) {
        user.balance += amount;
        user.realizedPnl += amount;
      }
      payments.push({ userId, amount, side: pos.side });
    }

    const liquidations: LiquidationInfo[] = [];
    if (runLiquidation) {
      this.runLiquidations(symbol, liquidations);
    }
    return { symbol, rate, payments, liquidations };
  }

  private runLiquidations(
    symbol: string,
    liquidations: LiquidationInfo[],
  ): void {
    const markPrice = this.getMarkPrice(symbol);
    if (markPrice <= 0) return;

    const toLiquidate: string[] = [];
    for (const [key, pos] of this.positions) {
      if (!key.endsWith(`:${symbol}`)) continue;
      const liqPrice = this.calcLiqPrice(
        pos.side,
        pos.averageEntryPrice,
        pos.leverage,
      );
      const shouldLiquidate =
        pos.side === "long" ? markPrice <= liqPrice : markPrice >= liqPrice;
      if (shouldLiquidate) {
        toLiquidate.push(key);
      }
    }

    for (const key of toLiquidate) {
      const pos = this.positions.get(key);
      if (!pos) continue;
      const userId = key.split(":")[0];
      const user = this.users.get(userId);
      if (!user) continue;

      const pnl =
        pos.side === "long"
          ? (markPrice - pos.averageEntryPrice) * pos.quantity
          : (pos.averageEntryPrice - markPrice) * pos.quantity;

      const remainingAfterPnl = pos.margin + pnl;
      if (remainingAfterPnl > 0) {
        const fund = this.insuranceFund.get(symbol) ?? 0;
        this.insuranceFund.set(symbol, fund + remainingAfterPnl);
      } else if (remainingAfterPnl < 0) {
        const loss = -remainingAfterPnl;
        const fund = this.insuranceFund.get(symbol) ?? 0;
        if (fund >= loss) {
          this.insuranceFund.set(symbol, fund - loss);
        } else {
          this.insuranceFund.set(symbol, 0);
          const remainingLoss = loss - fund;
          this.triggerADL(userId, symbol, pos, remainingLoss, markPrice);
        }
      }

      this.positions.delete(key);
      user.realizedPnl += pnl;
      liquidations.push({ userId, symbol, reason: "maintenance_margin" });
    }
  }

  private triggerADL(
    liquidatedUserId: string,
    symbol: string,
    liquidatedPos: PositionState,
    loss: number,
    bankruptcyPrice: number,
  ): void {
    const candidates: {
      userId: string;
      pos: PositionState;
      priority: number;
    }[] = [];
    for (const [key, pos] of this.positions) {
      if (!key.endsWith(`:${symbol}`)) continue;
      const candidateUserId = key.split(":")[0];
      if (candidateUserId === liquidatedUserId) continue;
      const unrealizedPnl =
        pos.side === "long"
          ? (this.getMarkPrice(symbol) - pos.averageEntryPrice) * pos.quantity
          : (pos.averageEntryPrice - this.getMarkPrice(symbol)) * pos.quantity;
      if (unrealizedPnl > 0) {
        const priority = unrealizedPnl * pos.leverage;
        candidates.push({ userId: candidateUserId, pos, priority });
      }
    }

    candidates.sort((a, b) => b.priority - a.priority);

    let remainingLoss = loss;
    for (const candidate of candidates) {
      if (remainingLoss <= 0) break;
      const posNotional =
        candidate.pos.averageEntryPrice * candidate.pos.quantity;
      const reduceQty = Math.min(
        candidate.pos.quantity,
        Math.ceil(remainingLoss / candidate.pos.averageEntryPrice),
      );
      this.adlEvents.push({
        userId: candidate.userId,
        symbol,
        reducedQuantity: reduceQty,
        bankruptcyPrice,
      });
      const reduceMargin =
        candidate.pos.margin * (reduceQty / candidate.pos.quantity);
      candidate.pos.quantity -= reduceQty;
      candidate.pos.margin -= reduceMargin;
      remainingLoss -= reduceQty * this.getMarkPrice(symbol);

      if (candidate.pos.quantity <= 0) {
        this.positions.delete(this.posKey(candidate.userId, symbol));
      }
    }
  }

  getInsuranceFund(symbol: string): { symbol: string; balance: number } {
    return { symbol, balance: this.insuranceFund.get(symbol) ?? 0 };
  }

  getADLEvents(): { events: ADLEvent[] } {
    return { events: [...this.adlEvents] };
  }

  hasUser(userId: string): boolean {
    return this.users.has(userId);
  }
}
