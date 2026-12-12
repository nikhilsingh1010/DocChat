import cookieParser from "cookie-parser";
import express from "express";
import helmet from "helmet";
import { authRouter } from "./auth/routes.js";
import { checkOrigin, loadSession, requireAuth } from "./auth/sessions.js";
import { chatRouter } from "./chat/routes.js";
import { pool } from "./db/pool.js";
import { documentsRouter } from "./documents/routes.js";
import { errorHandler, HttpError } from "./lib/http.js";
import { llmConfigured } from "./llm/client.js";

export function createApp() {
  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  // JSON API: no HTML is served, so a page CSP doesn't apply (and would break the PDF viewer).
  app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: "same-site" } }));
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());
  app.use(checkOrigin);
  app.use(loadSession);

  app.get("/api/health", async (_req, res) => {
    await pool.query("SELECT 1");
    res.json({ ok: true, llmConfigured: llmConfigured() });
  });

  app.use("/api/auth", authRouter);
  app.use("/api/documents", requireAuth, documentsRouter);
  app.use("/api/conversations", requireAuth, chatRouter);

  app.use("/api", () => {
    throw new HttpError(404, "Not found", "not_found");
  });
  app.use(errorHandler);
  return app;
}
