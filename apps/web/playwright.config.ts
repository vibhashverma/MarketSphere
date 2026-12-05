import { defineConfig, devices } from "@playwright/test";

const WEB = "http://localhost:3010";
// E2E runs against a real stack: API + FastAPI + Next (production build) + PostgreSQL (seeded dev DB).
export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"], ["html", { open: "never", outputFolder: "../../evidence/assessment-12-testing/playwright-report" }]],
  use: { baseURL: WEB, trace: "retain-on-failure", screenshot: "only-on-failure" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] }, grepInvert: /@mobile|@screens|@demo/ },
    { name: "demo", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 }, video: { mode: "on", size: { width: 1280, height: 800 } }, launchOptions: { slowMo: 120 } }, grep: /@demo/ },
    { name: "screens", use: { ...devices["Desktop Chrome"] }, grep: /@screens/ },
    { name: "mobile", use: { ...devices["Pixel 7"] }, grep: /@mobile/ },
  ],
  webServer: [
    { command: "npx tsx --env-file-if-exists=../../.env src/server.ts", cwd: "../api", url: "http://localhost:4410/healthz", reuseExistingServer: true, env: { WEB_ORIGIN: WEB }, timeout: 60_000 },
    { command: process.platform === "win32" ? "..\\recommendation\\.venv\\Scripts\\uvicorn app.main:app --port 8410" : "uvicorn app.main:app --port 8410", cwd: "../recommendation", url: "http://localhost:8410/healthz", reuseExistingServer: true, timeout: 60_000 },
    { command: "npx next start -p 3010", url: WEB, reuseExistingServer: true, timeout: 60_000 },
  ],
});
