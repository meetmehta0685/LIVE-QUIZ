import { createServer } from "node:http";
import { createAdapter } from "@socket.io/redis-adapter";
import { Redis } from "ioredis";
import pg from "pg";
import { Server } from "socket.io";
import { config } from "./config.js";
import { QuizEngine } from "./engine/QuizEngine.js";
import express from "express";
import { mountHttpRoutes } from "./http.js";
import { NoopRepository, PgRepository, type Repository } from "./persistence/Repository.js";
import { SocketGateway } from "./socket.js";
import { MemoryStore } from "./store/MemoryStore.js";
import { RedisStore } from "./store/RedisStore.js";
import type { Store } from "./store/Store.js";

async function main() {
  let store: Store;
  let redis: Redis | undefined;
  if (config.redisUrl) {
    redis = new Redis(config.redisUrl, { maxRetriesPerRequest: 3 });
    await redis.ping();
    store = new RedisStore(redis);
  } else {
    store = new MemoryStore();
  }

  let repo: Repository = new NoopRepository();
  if (config.databaseUrl) {
    repo = new PgRepository(new pg.Pool({ connectionString: config.databaseUrl, max: 10 }));
    await repo.init();
  }

  const app = express();
  const httpServer = createServer(app);
  const io = new Server(httpServer, {
    cors: { origin: "*" },
    // Small, frequent messages; keep pings tight so dead phones are noticed fast.
    pingInterval: 10_000,
    pingTimeout: 8_000,
  });
  if (redis) {
    // Fan-out across instances: a broadcast on one node reaches sockets on every node.
    io.adapter(createAdapter(redis.duplicate(), redis.duplicate()));
  }

  const gateway = new SocketGateway(io);
  const engine = new QuizEngine(store, repo, gateway, { timing: config.timing });
  gateway.attach(engine);

  const info = { store: redis ? "redis" : "memory", db: config.databaseUrl ? "postgres" : "none" };
  mountHttpRoutes(app, engine, info);
  httpServer.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      console.error(`Port ${config.port} is already in use: another copy of the server is probably running.`);
      console.error(`Stop it (or run: lsof -ti tcp:${config.port} | xargs kill), or set PORT in server/.env.`);
      process.exit(1);
    }
    throw err;
  });
  httpServer.listen(config.port, () => {
    console.log(`quiz server on http://localhost:${config.port} (store=${info.store}, db=${info.db})`);
  });
}

main().catch((err) => {
  console.error("Failed to start:", err);
  process.exit(1);
});
