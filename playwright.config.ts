import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  // Per machine, never committed: capture and compare on the same PC.
  snapshotPathTemplate: ".visual-baselines/{arg}{ext}",
  fullyParallel: true,
  workers: 4,
  retries: 0,
  use: {
    // The engine WebView2 uses, and installed on every Windows machine.
    channel: "msedge",
    baseURL: "http://localhost:1420",
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
  },
  expect: {
    toHaveScreenshot: { maxDiffPixelRatio: 0.002, animations: "disabled", caret: "hide" },
  },
  webServer: {
    command: "npm run dev",
    url: "http://localhost:1420/review/index.html",
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
