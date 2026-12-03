import { createServer } from "node:http";
import cors, { type CorsOptions } from "cors";
import express, { type ErrorRequestHandler } from "express";
import { Server } from "socket.io";
import { env } from "./config/env";
import { db } from "./database/db";
import { seedDatabase } from "./database/seed";
import { HttpError } from "./errors";
import { apiRouter } from "./routes/api";
import { attachSocketHandlers } from "./socket/socketHandler";

seedDatabase();

const app = express();
const httpServer = createServer(app);
const corsOptions: CorsOptions = {
  origin: (origin, callback) => {
    callback(
      null,
      !origin || env.corsOrigins.includes("*") || env.corsOrigins.includes(origin)
    );
  },
  methods: ["GET", "POST"]
};

app.disable("x-powered-by");
app.use(cors(corsOptions));
app.use(express.json({ limit: "1mb" }));

const io = new Server(httpServer, {
  cors: corsOptions
});
app.set("io", io);

attachSocketHandlers(io);

app.get(["/health", "/api/health"], (_req, res) => {
  try {
    db.prepare("SELECT 1").get();
    res.json({ status: "ok", database: "sqlite" });
  } catch (error) {
    console.error("Health check failed", error);
    res.status(503).json({ status: "unhealthy" });
  }
});
app.use("/api", apiRouter);
app.get(["/", "/api"], (_req, res) => {
  res.json({ message: "Welcome to Chatly server!" });
});
app.use((_req, res) => {
  res.status(404).json({ error: "Route not found" });
});
const errorHandler: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.message });
    return;
  }

  if (
    typeof error === "object" &&
    error !== null &&
    "type" in error &&
    error.type === "entity.parse.failed"
  ) {
    res.status(400).json({ error: "Malformed JSON request body" });
    return;
  }

  console.error("Unhandled HTTP error", error);
  res.status(500).json({ error: "Internal server error" });
};
app.use(errorHandler);

if (!process.env.VERCEL && require.main === module) {
  httpServer.listen(env.port, "0.0.0.0", () => {
    console.log(`Chatly server listening on 0.0.0.0:${env.port}`);
  });
}

function shutdown(): void {
  io.close(() => {
    db.close();
    process.exit(0);
  });
}

if (!process.env.VERCEL) {
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

export { app, httpServer };
