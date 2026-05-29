import express from "express";
import { PerpetualEngine } from "./engine.js";
import { createRoutes } from "./routes.js";

const PORT = parseInt(process.env.PORT ?? "3000", 10);

const engine = new PerpetualEngine();
const app = express();

app.use(express.json());

const api = createRoutes(engine);
app.use("/api", api);

app.get("/health", (_req: any, res: any) => {
  res.json({ status: "ok", timestamp: Date.now() });
});

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
