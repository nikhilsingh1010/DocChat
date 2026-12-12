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
      // No real API calls: answers.test.ts swaps in a scripted Claude; elsewhere the AI is simply off.
      ANTHROPIC_API_KEY: "",
      DISABLE_WORKER: "true",
    },
  },
});
