import "dotenv/config";
import { defineConfig } from "vitest/config";

const testDb = process.env.TEST_DATABASE_URL ?? "postgres://twiggy:twiggy@localhost:54329/twiggy_test";

export default defineConfig({
  test: {
    env: { DATABASE_URL: testDb, ORDER_STATUS_SCHEDULE_SECONDS: "30,90,300,600" },
    globalSetup: ["tests/global-setup.ts"],
    fileParallelism: false, // tests share one real database
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
