import { defineConfig } from "@playwright/test";

// A port of the suite's own, never 1420: a running `tauri dev` holds that one,
// and screenshotting whatever tree it serves would compare the wrong code.
const PORT = 1430;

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
    baseURL: `http://localhost:${PORT}`,
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
  },
  expect: {
    // `threshold` is per pixel: at Playwright's default of 0.2 a hairline
    // border can change colour, or vanish, without counting as a changed pixel.
    toHaveScreenshot: { maxDiffPixelRatio: 0.002, threshold: 0.05, animations: "disabled", caret: "hide" },
  },
  webServer: {
    command: `npx vite --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/review/index.html`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
