import { defineConfig } from "vitest/config";
import path from "node:path";

// Load repo .env, then point DATABASE_URL at the dedicated test database.
try {
  process.loadEnvFile(path.resolve(__dirname, "../../.env"));
} catch {}
const base = process.env.DATABASE_URL ?? "";
const testUrl = process.env.TEST_DATABASE_URL ?? base.replace(/\/[^/?]+(\?.*)?$/, "/marketsphere_test");

process.env.DATABASE_URL = testUrl;
export default defineConfig({
  test: {
    env: {
      LOG_LEVEL: "silent",
      NODE_ENV: "test",
      DATABASE_URL: testUrl,
      JWT_ACCESS_SECRET: "test-secret-test-secret-123456",
      WEBHOOK_SECRET: "test-webhook-secret",
    },
    globalSetup: ["./tests/global-setup.ts"],
    fileParallelism: false,
    testTimeout: 20000,
    hookTimeout: 30000,
  },
});
