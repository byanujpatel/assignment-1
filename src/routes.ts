import { Router } from "express";
import { PerpetualEngine } from "./engine.js";

export function createRoutes(engine: PerpetualEngine): Router {
  const router = Router();

  router.post("/reset", (_req: any, res: any) => {
    engine.reset();
    res.json({ ok: true });
  });

  router.post("/users", (req: any, res: any) => {
    const { userId, initialBalance } = req.body;
    if (!userId || typeof initialBalance !== "number") {
      res.status(400).json({ error: "userId and initialBalance required" });
      return;
    }
    engine.createUser(userId, initialBalance);
    res.json({ userId });
  });

  router.post("/orders", (req: any, res: any) => {
    const {
      userId,
      symbol,
      side,
      type,
      price,
      quantity,
      leverage,
      postOnly,
      clientOrderId,
    } = req.body;
    if (
      !userId ||
      !side ||
      !type ||
      typeof price !== "number" ||
      typeof quantity !== "number"
    ) {
      res.status(400).json({ error: "Missing required fields" });
      return;
    }
    if (!engine.hasUser(userId)) {
      res.json({
        orderId: "",
        status: "rejected",
        reason: "user not found",
        fills: [],
        remainingQuantity: 0,
        cancelledQuantity: quantity,
        margin: { locked: 0, used: 0, released: 0 },
      });
      return;
    }
    const result = engine.placeOrder({
      userId,
      symbol,
      side,
      type,
      price,
      quantity,
      leverage: leverage ?? 1,
      postOnly: postOnly ?? false,
      clientOrderId,
    });
    res.json(result);
  });

  router.get("/orderbook/:symbol", (req: any, res: any) => {
    const symbol = req.params.symbol;
    const book = engine.getOrderBook(symbol);
    res.json(book);
  });

  router.get("/users/:userId/balance", (req: any, res: any) => {
    const userId = req.params.userId;
    const balance = engine.getBalance(userId);
    if (!balance) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    res.json(balance);
  });

  router.get("/users/:userId/positions", (req: any, res: any) => {
    const userId = req.params.userId;
    const positions = engine.getPositions(userId);
    if (!positions) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    res.json(positions);
  });

  router.post("/mark-price", (req: any, res: any) => {
    const { symbol, markPrice, timestamp, runLiquidation } = req.body;
    if (!symbol || typeof markPrice !== "number") {
      res.status(400).json({ error: "symbol and markPrice required" });
      return;
    }
    const result = engine.setMarkPrice(
      symbol,
      markPrice,
      runLiquidation ?? false,
    );
    res.json(result);
  });

  router.post("/funding", (req: any, res: any) => {
    const { symbol, rate, timestamp, runLiquidation } = req.body;
    if (!symbol) {
      res.status(400).json({ error: "symbol and rate required" });
      return;
    }
    const result = engine.applyFunding(symbol, rate, runLiquidation ?? false);
    res.json(result);
  });

  router.get("/insurance-fund/:symbol", (req: any, res: any) => {
    const symbol = req.params.symbol;
    const fund = engine.getInsuranceFund(symbol);
    res.json(fund);
  });

  router.get("/adl-events", (_req: any, res: any) => {
    const events = engine.getADLEvents();
    res.json(events);
  });

  return router;
}
