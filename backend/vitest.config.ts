import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    globalSetup: ["test/globalSetup.ts"],
    // Integration tests share one database; run files one at a time.
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 120_000,
    env: {
      NODE_ENV: "test",
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgres://docchat:docchat@localhost:5544/docchat_test",
      UPLOAD_DIR: "./data/test-uploads",
      APP_ORIGIN: "http://localhost:3000",
      // Tests never call the LLM: summaries are skipped and chat routes are tested for access control only.
      ANTHROPIC_API_KEY: "",
      DISABLE_WORKER: "true",
    },
  },
});
