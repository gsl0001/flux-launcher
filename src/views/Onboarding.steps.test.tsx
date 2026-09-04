// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Onboarding, { STEPS } from "./Onboarding";
import WhatsNew, { WHATS_NEW_KEY, markWhatsNewSeen, shouldShowWhatsNew } from "../components/onboarding/WhatsNew";
import type { FluxConfig } from "../lib/commands";

const calls: Array<{ cmd: string; args: unknown }> = [];

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: unknown) => {
    calls.push({ cmd, args });
    if (cmd === "index_apps") return [];
    return null;
  },
}));

vi.mock("@tauri-apps/plugin-autostart", () => ({
  isEnabled: async () => false,
  enable: async () => {},
  disable: async () => {},
}));

const config = (over: Partial<FluxConfig> = {}): FluxConfig =>
  ({
    schema: 2,
    onboarded: false,
    hotkey: "Ctrl+Space",
    clipboard_hotkey: "Ctrl+Alt+V",
    audio_cycle_hotkey: "Ctrl+Alt+O",
    accent: "amber",
    surface: "glass",
    layout: "workbench",
    motion: "instant",
    autostart: false,
    opacity: 0.8,
    pins: [],
    workspaces: [],
    commands: [],
    widget_cards: [],
    clipboard_enabled: false,
    ...over,
  }) as FluxConfig;

/**
 * A minimal `localStorage`, installed because this jsdom build's own does not
 * carry `clear` and these tests need a known starting point per case.
 */
beforeEach(() => {
  calls.length = 0;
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
});

afterEach(cleanup);

/**
 * Walks forward `n` steps.
 *
 * The primary button's *accessible* name is "Continue to <the next step>" —
 * the visible label is the shorter one — and it is the accessible name a test
 * standing in for a keyboard user has to press.
 */
const advance = async (n: number) => {
  for (let i = 0; i < n; i += 1) {
    fireEvent.click(screen.getByRole("button", { name: `Continue to ${STEPS[i + 1].title}` }));
    // `AnimatePresence mode="wait"` holds the outgoing pane on screen until its
    // exit finishes, so the next step's content is not in the tree on the same
    // commit as the click. Waiting on the counter is waiting on the swap.
    await screen.findByText(`Step ${i + 2} of ${STEPS.length} — ${STEPS[i + 1].title}`);
  }
};

describe("the step list", () => {
  /** OB-1: seven steps, and the counter derives from the list. */
  it("has OB-1's seven steps in OB-1's order", () => {
    expect(STEPS.map((s) => s.title)).toEqual([
      "Welcome",
      "Appearance",
      "Shortcut",
      "Pins",
      "Workspace",
      "Clipboard",
      "Search & speed",
    ]);
  });

  it("derives the counter from the list", () => {
    render(<Onboarding config={config()} onUpdate={vi.fn(async () => true)} onFinished={vi.fn()} />);
    expect(screen.getByText(`Step 1 of ${STEPS.length} — Welcome`)).toBeTruthy();
  });
});

describe("OB-7, the clipboard question", () => {
  it("asks with two buttons and pre-selects neither", async () => {
    render(<Onboarding config={config()} onUpdate={vi.fn(async () => true)} onFinished={vi.fn()} />);
    await advance(5);

    const yes = await screen.findByRole("button", { name: "Turn on clipboard history" });
    const no = screen.getByRole("button", { name: "Not now" });
    expect(yes.getAttribute("aria-pressed")).toBe("false");
    expect(no.getAttribute("aria-pressed")).toBe("false");
    // Equally weighted: neither carries the accent border that marks the
    // primary action anywhere else in the wizard.
    expect(yes.className).toBe(no.className);
  });

  /** OB-7: a run that never answers writes nothing for the field. */
  it("writes no clipboard field when the question is skipped", async () => {
    const update = vi.fn(async (_patch: Partial<FluxConfig>) => true);
    render(<Onboarding config={config()} onUpdate={update} onFinished={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: /Skip the rest of setup/ }));
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][0]).not.toHaveProperty("clipboard_enabled");
    expect(calls.some((c) => c.cmd === "clipboard_set_capture")).toBe(false);
  });

  /** OB-7: "Not now" writes false explicitly, so an upgrader's `true` is
   *  actually turned off rather than left alone. */
  it("writes false when the user answers Not now", async () => {
    const update = vi.fn(async (_patch: Partial<FluxConfig>) => true);
    render(<Onboarding config={config()} onUpdate={update} onFinished={vi.fn()} />);
    await advance(5);

    fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
    fireEvent.click(await screen.findByRole("button", { name: "Continue to Search & speed" }));
    fireEvent.click(await screen.findByRole("button", { name: "Finish setup" }));

    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][0]).toMatchObject({ clipboard_enabled: false, onboarded: true });
  });

  /** CL-9: turning it on installs the listener through Rust, not the config. */
  it("installs the listener through Rust when the user says yes", async () => {
    const update = vi.fn(async (_patch: Partial<FluxConfig>) => true);
    render(<Onboarding config={config()} onUpdate={update} onFinished={vi.fn()} />);
    await advance(5);

    fireEvent.click(await screen.findByRole("button", { name: "Turn on clipboard history" }));
    fireEvent.click(await screen.findByRole("button", { name: "Continue to Search & speed" }));
    fireEvent.click(await screen.findByRole("button", { name: "Finish setup" }));

    await waitFor(() =>
      expect(calls.some((c) => c.cmd === "clipboard_set_capture")).toBe(true),
    );
    expect(calls.find((c) => c.cmd === "clipboard_set_capture")?.args).toMatchObject({
      enabled: true,
    });
    expect(update.mock.calls[0][0]).toMatchObject({ clipboard_enabled: true });
  });
});

describe("OB-2, no step blocks", () => {
  it("lets every new step be advanced without answering", async () => {
    render(<Onboarding config={config()} onUpdate={vi.fn(async () => true)} onFinished={vi.fn()} />);
    await advance(6);
    expect(screen.getByText(`Step 7 of ${STEPS.length} — Search & speed`)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Finish setup" }).hasAttribute("disabled")).toBe(false);
  });
});

describe("OB-3, the elevation moment", () => {
  it("describes the helper without requesting it", async () => {
    render(<Onboarding config={config()} onUpdate={vi.fn(async () => true)} onFinished={vi.fn()} />);
    await advance(6);

    expect(await screen.findByText(/master file table/)).toBeTruthy();
    expect(screen.getByText(/Flux will ask when you turn it on in Settings/)).toBeTruthy();
    // Nothing that would raise UAC, and no install button on this screen.
    expect(screen.queryByRole("button", { name: /Install the helper/ })).toBeNull();
  });
});

describe("OB-9, snippet import", () => {
  it("offers a file picker on the last step", async () => {
    render(<Onboarding config={config()} onUpdate={vi.fn(async () => true)} onFinished={vi.fn()} />);
    await advance(6);
    expect(await screen.findByLabelText("Import snippets from a file")).toBeTruthy();
  });
});

describe("OB-10 and OB-11, the upgrade path", () => {
  /** OB-11: never on a fresh install, which had onboarding instead. */
  it("does not offer the sheet to an install that is not onboarded", () => {
    expect(shouldShowWhatsNew(config({ onboarded: false }))).toBe(false);
  });

  it("offers the sheet to an install that was already onboarded", () => {
    expect(shouldShowWhatsNew(config({ onboarded: true }))).toBe(true);
  });

  /** OB-11: shown once, and the flag survives a restart. */
  it("stops offering the sheet once it has been dismissed", () => {
    markWhatsNewSeen();
    expect(window.localStorage.getItem(WHATS_NEW_KEY)).not.toBeNull();
    expect(shouldShowWhatsNew(config({ onboarded: true }))).toBe(false);
  });

  /** OB-10: nothing is turned on, and the keys are the discoverable part. */
  it("lists the new features with their keys and changes no setting", async () => {
    const onSetUp = vi.fn();
    const onDismiss = vi.fn();
    render(<WhatsNew config={config({ onboarded: true })} onSetUp={onSetUp} onDismiss={onDismiss} />);

    expect(screen.getByText(/Nothing here has been turned on for you/)).toBeTruthy();
    expect(screen.getByText("Ctrl + Alt + V")).toBeTruthy();
    expect(screen.getByText("Ctrl + Alt + O")).toBeTruthy();

    fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
    expect(onDismiss).toHaveBeenCalled();
    expect(calls.some((c) => c.cmd === "set_config")).toBe(false);
  });

  /** Focus lands on the button that changes nothing, as ConfirmDialog does. */
  it("puts focus on Not now", () => {
    render(<WhatsNew config={config({ onboarded: true })} onSetUp={vi.fn()} onDismiss={vi.fn()} />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Not now" }));
  });
});
