// src/test/renderLauncher.tsx
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { expect } from "vitest";
import App from "../App";
import { installFakeBackend, type FakeOptions } from "../builder/fakeBackend";
import { WHATS_NEW_KEY } from "../components/onboarding/WhatsNew";
import { RefreshProvider } from "../lib/RefreshProvider";
import type { LauncherLayout } from "../lib/themeContract";

const realFetch = window.fetch;

// The first render loads the whole app; on a CI runner that can take longer
// than waitFor's one-second default.
const BOOT = { timeout: 10_000 };

/** Undoes `installFakeBackend` and unmounts what a test rendered. */
export function uninstallFake() {
  cleanup();
  window.fetch = realFetch;
  const w = window as unknown as Record<string, unknown>;
  delete w.__TAURI_INTERNALS__;
  delete w.__TAURI_EVENT_PLUGIN_INTERNALS__;
  delete w.__fluxEmit;
  delete w.__fluxCalls;
}

/** A store that works: jsdom has one on some Node versions and not on others,
 *  and without one What's New can't tell it was seen. A store a test already
 *  installed is kept. */
function ensureStorage() {
  try {
    window.localStorage.getItem(WHATS_NEW_KEY);
    return;
  } catch {
    // Missing or unusable: install one below.
  }
  const store = new Map<string, string>();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    },
  });
}

/** The whole app on the fake backend, in one layout, once the search field is
 *  up; with a query, once its first result is. `shown` puts it inside the
 *  provider `LauncherRoot` supplies, so what polls only while the launcher is
 *  up (the sidebar's toggles) polls. */
export async function renderLauncher(layout: LauncherLayout, query?: string, shown = false, fake: Partial<FakeOptions> = {}) {
  ensureStorage();
  // What's New is a one-time card over the launcher; these renders are after it.
  window.localStorage.setItem(WHATS_NEW_KEY, "1");
  installFakeBackend({ theme: "noir", layout, ...fake });
  const view = render(shown ? <RefreshProvider><App /></RefreshProvider> : <App />);
  const input = await waitFor(() => {
    const found = view.container.querySelector<HTMLInputElement>('input[role="combobox"]');
    expect(found).not.toBeNull();
    return found!;
  }, BOOT);
  if (query) {
    fireEvent.change(input, { target: { value: query } });
    await waitFor(() => expect(view.container.querySelector('[role="option"]')).not.toBeNull(), BOOT);
  }
  return view;
}
