import { createServer } from "node:http";
import cors, { type CorsOptions } from "cors";
import express, { type ErrorRequestHandler } from "express";
import { Server } from "socket.io";
import { env } from "./config/env";
import { db, initializeDatabase } from "./database/db";
import { seedDatabase } from "./database/seed";
import { asyncHandler, HttpError } from "./errors";
import { apiRouter } from "./routes/api";
import { attachSocketHandlers } from "./socket/socketHandler";

const app = express();
const httpServer = createServer(app);
const corsOptions: CorsOptions = {
  origin: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
  credentials: true
};


app.disable("x-powered-by");
app.use(cors(corsOptions));
app.use(express.json({ limit: "1mb" }));

let serverInitialization: Promise<void> | undefined;
function initializeServer(): Promise<void> {
  if (!serverInitialization) {
    serverInitialization = initializeDatabase()
      .then(seedDatabase)
      .then(() => undefined)
      .catch((error: unknown) => {
        serverInitialization = undefined;
        throw error;
      });
  }
  return serverInitialization;
}

app.use((_req, _res, next) => {
  void initializeServer().then(() => next(), next);
});

const io = new Server(httpServer, {
  path: "/api/socket-io/socket.io",
  cors: corsOptions
});
app.set("io", io);

attachSocketHandlers(io);

app.get(
  ["/", "/api", "/health", "/api/health"],
  asyncHandler(async (_req, res) => {
    await db.execute("SELECT 1");
    res.json({ status: "ok", database: "turso" });
  })
);
app.use("/api", apiRouter);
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
export default app;
