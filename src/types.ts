export interface FillInfo {
  price: number;
  quantity: number;
  makerOrderId: string;
  makerUserId: string;
  takerUserId: string;
}

export interface MarginInfo {
  locked: number;
  used: number;
  released: number;
}

export interface PlaceOrderResponse {
  orderId: string;
  status: string;
  reason?: string;
  fills: FillInfo[];
  remainingQuantity: number;
  cancelledQuantity: number;
  margin: MarginInfo;
}

export interface BalanceResponse {
  userId: string;
  availableBalance: number;
  lockedMargin: number;
  totalEquity: number;
  realizedPnl: number;
}

export interface PositionInfo {
  symbol: string;
  side: string;
  quantity: number;
  averageEntryPrice: number;
  margin: number;
  unrealizedPnl: number;
  liquidationPrice: number;
}

export interface PositionsResponse {
  userId: string;
  positions: PositionInfo[];
}

export interface OrderBookEntry {
  orderId: string;
  userId: string;
  price: number;
  quantity: number;
}

export interface OrderBookResponse {
  symbol: string;
  bids: OrderBookEntry[];
  asks: OrderBookEntry[];
}

export interface LiquidationInfo {
  userId: string;
  symbol: string;
  reason: string;
}

export interface PaymentInfo {
  userId: string;
  amount: number;
  side: string;
}

export interface ADLEvent {
  userId: string;
  symbol: string;
  reducedQuantity: number;
  bankruptcyPrice: number;
}
