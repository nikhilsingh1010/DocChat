import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().default("postgres://docchat:docchat@localhost:5544/docchat"),
  // Origins allowed to make state-changing requests (CSRF defence in addition to SameSite cookies).
  APP_ORIGIN: z.string().default("http://localhost:3000"),
  UPLOAD_DIR: z.string().default("./data/uploads"),
  MAX_UPLOAD_MB: z.coerce.number().default(50),
  MAX_PDF_PAGES: z.coerce.number().default(1500),
  SESSION_TTL_DAYS: z.coerce.number().default(14),
  COOKIE_SECURE: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),

  ANTHROPIC_API_KEY: z.string().optional(),
  CHAT_MODEL: z.string().default("claude-opus-5-5"),
  SUMMARY_MODEL: z.string().default("claude-opus-5-5"),
  // Characters of document text sent for the automatic summary (~4 chars per token).
  SUMMARY_MAX_CHARS: z.coerce.number().default(200_000),

  EMBEDDING_MODEL: z.string().default("Xenova/bge-small-en-v1.5"),
  MODEL_CACHE_DIR: z.string().default("./data/models"),

  // Retrieval tuning.
  RETRIEVAL_TOP_K: z.coerce.number().default(8),
  RETRIEVAL_CANDIDATES: z.coerce.number().default(40),
  // Vector-only matches below this cosine similarity are dropped as noise.
  MIN_VECTOR_SIMILARITY: z.coerce.number().default(0.5),

  WORKER_CONCURRENCY: z.coerce.number().default(1),
  DISABLE_WORKER: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
});

export type Config = z.infer<typeof schema>;
export const config: Config = schema.parse(process.env);
