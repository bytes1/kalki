import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/browser",
  workers: 2,
  timeout: 60_000,
  use: {
    ...devices["Desktop Chrome"],
    channel: process.env.KALKI_BROWSER_CHANNEL || undefined,
    baseURL: "http://127.0.0.1:3012",
  },
  webServer: {
    command: "pnpm start --hostname 127.0.0.1 --port 3012",
    env: {
      APP_ORIGIN: "http://127.0.0.1:3012",
      ...(process.env.KALKI_EXPECT_NO_DB === "1" ? { DATABASE_URL: "", DATABASE_URL_UNPOOLED: "", BLOCKFROST_PROJECT_ID: "" } : {}),
    },
    url: "http://127.0.0.1:3012/api/health",
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
