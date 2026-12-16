// src/main.window.test.ts
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.resetModules();
  delete document.documentElement.dataset.fluxWindow;
  document.body.innerHTML = "";
});

async function boot(search: string) {
  window.history.replaceState(null, "", `/${search}`);
  document.body.innerHTML = '<div id="root"></div>';
  // Neither root is needed to read the attribute, and loading them would pull
  // the whole app into the test.
  vi.doMock("./views/WidgetWindow", () => ({ default: () => null }));
  vi.doMock("./LauncherRoot", () => ({ default: () => null }));
  await import("./main");
}

describe("data-flux-window", () => {
  it("is widget in a widget window", async () => {
    await boot("?view=widget&card=clock&slot=0");
    expect(document.documentElement.dataset.fluxWindow).toBe("widget");
  });

  it("is launcher everywhere else", async () => {
    await boot("");
    expect(document.documentElement.dataset.fluxWindow).toBe("launcher");
  });
});
