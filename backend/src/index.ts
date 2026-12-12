import { createApp } from "./app.js";
import { config } from "./config.js";
import { migrate } from "./db/migrate.js";
import { pool } from "./db/pool.js";
import { startWorker, stopWorker } from "./ingestion/worker.js";
import { warmUpEmbeddings } from "./rag/embeddings.js";

async function main() {
  await waitForDatabase();
  await migrate();
  await warmUpEmbeddings();
  if (!config.ANTHROPIC_API_KEY) {
    console.warn("[startup] ANTHROPIC_API_KEY is not set: uploads work, but answers and summaries are disabled.");
  }
  const server = createApp().listen(config.PORT, () => console.log(`[api] listening on :${config.PORT}`));
  if (!config.DISABLE_WORKER) startWorker();

  const shutdown = () => {
    console.log("[api] shutting down");
    stopWorker();
    server.close(() => void pool.end().then(() => process.exit(0)));
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

async function waitForDatabase() {
  for (let attempt = 1; ; attempt++) {
    try {
      await pool.query("SELECT 1");
      return;
    } catch (err) {
      if (attempt >= 30) throw err;
      console.log(`[startup] waiting for database (${attempt})`);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

main().catch((err) => {
  console.error("[startup] fatal", err);
  process.exit(1);
});
