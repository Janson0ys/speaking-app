import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60000,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: "http://localhost:4173",
    channel: "chrome",
    launchOptions: { args: ["--use-fake-device-for-media-stream"] }, // a microphone that beeps, for the recording tests
    locale: "zh-CN",
    timezoneId: "Australia/Sydney",
  },
  projects: [
    { name: "phone", use: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 } },
    { name: "desktop", use: { viewport: { width: 1280, height: 800 } } },
  ],
  webServer: { command: "node serve.mjs", port: 4173, reuseExistingServer: true },
});
