// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Clipboard from "./Clipboard";
import Diagnostics from "./Diagnostics";
import General from "./General";
import Privacy, { DATA_INVENTORY, PRIVACY_STATEMENT } from "./Privacy";
import Search from "./Search";
import Snippets, { previewBody, triggerCollision } from "./Snippets";
import Windows from "./Windows";
import { SECTIONS } from "../../views/Settings";
import type { FluxConfig, Snippet } from "../../lib/commands";

/**
 * One fake backend for all nine pages.
 *
 * Keyed on the command name rather than mocked per test, because what these
 * tests are actually asserting is that each control reads the config it was
 * given and writes the field the requirement names — and a per-test mock of
 * eight commands buries that in setup.
 */
const answers: Record<string, unknown> = {};
const calls: Array<{ cmd: string; args: unknown }> = [];

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: unknown) => {
    calls.push({ cmd, args });
    if (cmd in answers) return answers[cmd];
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
    onboarded: true,
    hotkey: "Ctrl+Space",
    clipboard_hotkey: "Ctrl+Alt+V",
    audio_cycle_hotkey: "Ctrl+Alt+O",
    accent: "amber",
    surface: "glass",
    layout: "workbench",
    motion: "subtle",
    autostart: false,
    live_window_previews: false,
    widgets: false,
    widget_pos: {},
    widget_scale: {},
    widget_cards: [],
    widget_theme: "dark",
    widget_tools: [],
    launch_vertical: false,
    launch_columns: 5,
    weather_place: "",
    opacity: 0.8,
    pins: [],
    workspaces: [],
    commands: [],
    clipboard_enabled: false,
    clipboard_budget_bytes: 1024 * 1024 * 1024,
    clipboard_max_age_days: null,
    clipboard_exclude: ["keepass.exe"],
    audio_keep_comms_device: false,
    audio_favourites: [],
    quick_toggles: ["wifi", "bluetooth", "dark_mode"],
    quick_toggles_experimental: false,
    dark_mode_apps_only: false,
    quicklook_space_always: false,
    snippets_expand_enabled: false,
    snippets_exclude: [],
    snippets_exclude_is_allowlist: false,
    ...over,
  }) as FluxConfig;

beforeEach(() => {
  calls.length = 0;
  for (const key of Object.keys(answers)) delete answers[key];
  answers.get_hotkey_status = true;
  answers.named_hotkey_status = ["clipboard", "audio_cycle"];
  answers.get_settings_index = [{ id: "a" }, { id: "b" }];
  answers.clipboard_status = {
    enabled: false,
    items: 412,
    pinned: 3,
    used_bytes: 5_000_000,
    pinned_bytes: 1000,
    budget_bytes: 1024 * 1024 * 1024,
    updates: 0,
    counters: {},
    windows_history: true,
  };
  answers.process_stats = {
    host_bytes: 90_000_000,
    webview_bytes: 120_000_000,
    total_bytes: 210_000_000,
    process_count: 3,
    log_bytes: 2_500_000,
    uptime_ms: 65_000,
    version: "0.1.0",
  };
  answers.audio_diagnostics = {
    switching_available: true,
    probe_error: null,
    windows_build: 26100,
    endpoint_count: 4,
  };
  answers.toggles_diagnostics = [];
  answers.crash_notice = { at_ms: 0, unacknowledged: false, count: 0 };
  answers.snippets_list = [];
});

afterEach(cleanup);

const wrote = (cmd: string) => calls.filter((c) => c.cmd === cmd);

describe("the rail", () => {
  /** ST-1: the rail is exactly these nine pages plus About, in this order. */
  it("is ST-1's list, in ST-1's order", () => {
    expect(SECTIONS.map((s) => s.label)).toEqual([
      "General",
      "Search",
      "Windows",
      "Clipboard",
      "Snippets",
      "Commands",
      "Appearance",
      "Privacy",
      "Diagnostics",
      "About",
    ]);
  });
});

describe("General", () => {
  /** ST-1, KB-1: three rebindable rows, and only the ones Flux registers. */
  it("shows one row per shortcut Flux actually registers", async () => {
    render(<General config={config()} update={vi.fn(async () => true)} apps={[]} />);

    for (const label of ["launcher shortcut", "clipboard shortcut", "audio-cycle shortcut"]) {
      expect(
        await screen.findByRole("button", { name: new RegExp(`Change the ${label}`) }),
      ).toBeTruthy();
    }
  });

  /** Each row shows the combination the config holds, not a hardcoded default. */
  it("shows each row's own combination", async () => {
    render(
      <General
        config={config({ audio_cycle_hotkey: "Ctrl+Shift+O" })}
        update={vi.fn(async () => true)}
        apps={[]}
      />,
    );
    expect(
      await screen.findByRole("button", {
        // `formatHotkey` spaces the plus signs, so the name is the pretty form.
        name: /Change the audio-cycle shortcut, currently Ctrl . Shift . O/,
      }),
    ).toBeTruthy();
  });

  /** KB-3: an unbound shortcut says so and offers the KB-1 fallback. */
  it("offers the fallback when a shortcut is not registered", async () => {
    answers.named_hotkey_status = ["clipboard"]; // audio cycle lost the race
    render(<General config={config()} update={vi.fn(async () => true)} apps={[]} />);

    expect(
      await screen.findByRole("button", { name: /Use Ctrl . Shift . O instead/ }),
    ).toBeTruthy();
    expect(screen.getByText(/The audio-cycle shortcut is not registered/)).toBeTruthy();
  });

  /** ST-1's overlay-layout row, moved here from Appearance. */
  it("writes the layout the segmented control picks", async () => {
    const update = vi.fn(async () => true);
    render(<General config={config()} update={update} apps={[]} />);

    fireEvent.click(await screen.findByRole("radio", { name: "Command sheet" }));
    expect(update).toHaveBeenCalledWith({ layout: "sheet" });
  });

  /** QT-1 and QT-2's two settings. */
  it("writes the quick-toggle settings", async () => {
    const update = vi.fn(async () => true);
    render(<General config={config()} update={update} apps={[]} />);

    fireEvent.click(await screen.findByRole("switch", { name: "Experimental toggles" }));
    expect(update).toHaveBeenCalledWith({ quick_toggles_experimental: true });

    fireEvent.click(screen.getByRole("switch", { name: "Only change apps, not the taskbar" }));
    expect(update).toHaveBeenCalledWith({ dark_mode_apps_only: true });
  });
});

describe("Windows", () => {
  /** PA-24: the toggle, and the yellow-border sentence that justifies its default. */
  it("draws the live-preview switch with its yellow-border description", () => {
    const update = vi.fn(async () => true);
    render(<Windows config={config()} update={update} />);

    const toggle = screen.getByRole("switch", { name: "Live window previews" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText(/yellow border/)).toBeTruthy();

    fireEvent.click(toggle);
    expect(update).toHaveBeenCalledWith({ live_window_previews: true });
  });

  it("reads the switch from the config", () => {
    render(<Windows config={config({ live_window_previews: true })} update={vi.fn()} />);
    expect(
      screen.getByRole("switch", { name: "Live window previews" }).getAttribute("aria-checked"),
    ).toBe("true");
  });
});

describe("Clipboard", () => {
  /** ST-8: retention writes through the command that prunes, not the config. */
  it("writes retention through clipboard_set_retention", async () => {
    render(<Clipboard config={config()} />);
    await screen.findByText("412");

    fireEvent.click(screen.getByRole("radio", { name: /24 hours/ }));

    await waitFor(() => expect(wrote("clipboard_set_retention").length).toBe(1));
    expect(wrote("clipboard_set_retention")[0].args).toMatchObject({
      maxAgeDays: 1,
      clearMaxAge: false,
    });
  });

  /** ST-8: "until I delete it" has to clear the age, not merely omit it. */
  it("clears the age limit rather than omitting it", async () => {
    render(<Clipboard config={config({ clipboard_max_age_days: 7 })} />);
    await screen.findByText("412");

    fireEvent.click(screen.getByRole("radio", { name: /Until I delete it/ }));

    await waitFor(() => expect(wrote("clipboard_set_retention").length).toBe(1));
    expect(wrote("clipboard_set_retention")[0].args).toMatchObject({ clearMaxAge: true });
  });

  /** CL-9: the capture switch goes through the command that stops the listener. */
  it("turns capture on through clipboard_set_capture", async () => {
    render(<Clipboard config={config()} />);
    fireEvent.click(await screen.findByRole("switch", { name: "Capture clipboard history" }));

    await waitFor(() => expect(wrote("clipboard_set_capture").length).toBe(1));
    expect(wrote("clipboard_set_capture")[0].args).toMatchObject({
      enabled: true,
      deleteExisting: false,
    });
  });

  /** CL-20: the Win+V line, and only when Windows' own history is actually on. */
  it("mentions Windows' own history when it is on, and not when it is off", async () => {
    const { unmount } = render(<Clipboard config={config()} />);
    expect(await screen.findByText(/Windows also keeps a 25-item history/)).toBeTruthy();
    unmount();
    cleanup();

    answers.clipboard_status = { ...(answers.clipboard_status as object), windows_history: false };
    render(<Clipboard config={config()} />);
    await screen.findByText("412");
    expect(screen.queryByText(/Windows also keeps a 25-item history/)).toBeNull();
  });

  /** ST-8: an excluded app is lower-cased to a base name; a duplicate is refused. */
  it("normalises an excluded app and refuses a duplicate", async () => {
    render(<Clipboard config={config()} />);
    const field = await screen.findByLabelText("Add to Excluded apps");

    fireEvent.change(field, { target: { value: "C:\\Apps\\Bitwarden.EXE" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(wrote("clipboard_set_exclusions").length).toBe(1));
    expect(wrote("clipboard_set_exclusions")[0].args).toEqual({
      exclude: ["keepass.exe", "bitwarden.exe"],
    });

    fireEvent.change(field, { target: { value: "keepass.exe" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getByText("keepass.exe is already excluded.")).toBeTruthy();
    expect(wrote("clipboard_set_exclusions").length).toBe(1);
  });

  /** KB-11: clearing everything confirms, and the count is in the question. */
  it("confirms before clearing, naming the counts", async () => {
    render(<Clipboard config={config()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Clear history" }));

    expect(screen.getByText(/Delete all 412 clipboard entries\? The 3 pinned ones go too/)).toBeTruthy();
    expect(wrote("clipboard_clear").length).toBe(0);
  });
});

describe("Snippets", () => {
  /** ST-10: an exact collision is refused and names the owner. */
  it("names the snippet that already owns a trigger", () => {
    const all = [
      { id: "1", trigger: "sig", name: "Signature", case_sensitive: false } as Snippet,
    ];
    expect(triggerCollision("sig", false, "2", all)).toBe("Signature already uses that trigger.");
  });

  /** ST-10: a strict prefix is allowed — the longer one wins at match time. */
  it("allows a trigger that is a prefix of another", () => {
    const all = [{ id: "1", trigger: "sigfull", name: "Long", case_sensitive: false } as Snippet];
    expect(triggerCollision("sig", false, "2", all)).toBeNull();
  });

  it("does not call a snippet a collision with itself", () => {
    const all = [{ id: "1", trigger: "sig", name: "Signature", case_sensitive: false } as Snippet];
    expect(triggerCollision("sig", false, "1", all)).toBeNull();
  });

  /** ST-9: the preview resolves {date:FMT} to today. */
  it("previews a date placeholder as today", () => {
    expect(previewBody("on {date:yyyy-MM-dd}", new Date(2026, 8, 4))).toBe("on 2026-09-04");
  });

  /** SN-8: the switch, and the one-screen explanation beside it. */
  it("explains the keyboard hook beside the expansion switch", async () => {
    const update = vi.fn(async () => true);
    render(<Snippets config={config()} update={update} />);

    const toggle = await screen.findByRole("switch", { name: "Expand snippets as I type" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText(/keyboard hook that holds the last 64 characters in memory/)).toBeTruthy();

    fireEvent.click(toggle);
    expect(update).toHaveBeenCalledWith({ snippets_expand_enabled: true });
  });

  /** ST-11: the exclusion list writes the field, base-named and lower-cased. */
  it("adds an exclusion as a lower-case base name", async () => {
    const update = vi.fn(async () => true);
    render(<Snippets config={config()} update={update} />);

    fireEvent.change(await screen.findByLabelText("Add to Snippet exclusions"), {
      target: { value: "C:\\Windows\\System32\\WindowsTerminal.exe" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(update).toHaveBeenCalledWith({ snippets_exclude: ["windowsterminal.exe"] });
  });
});

describe("Search", () => {
  /** The catalogue's size is read, never written down. */
  it("reads the settings catalogue size from the backend", async () => {
    render(<Search config={config()} update={vi.fn(async () => true)} />);
    expect(await screen.findByText("2 entries")).toBeTruthy();
  });

  /** QL-1: the space-bar opt-out, reading and writing its own field. */
  it("writes the Quick Look space opt-out", async () => {
    const update = vi.fn(async () => true);
    render(<Search config={config()} update={update} />);

    const toggle = await screen.findByRole("switch", { name: "Space always previews" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    expect(update).toHaveBeenCalledWith({ quicklook_space_always: true });
  });

  it("reads the space opt-out from the config", async () => {
    render(<Search config={config({ quicklook_space_always: true })} update={vi.fn()} />);
    expect(
      (await screen.findByRole("switch", { name: "Space always previews" })).getAttribute(
        "aria-checked",
      ),
    ).toBe("true");
  });

  /** CL-16: the clipboard source switch says it never joins the general pool. */
  it("says the clipboard never mixes into ordinary results", async () => {
    render(<Search config={config()} update={vi.fn(async () => true)} />);
    expect(await screen.findByText(/never mixed into ordinary results/)).toBeTruthy();
  });
});

describe("Privacy", () => {
  /** PR-1: the shipped copy is the statement, clause for clause. */
  it("renders §7.1's statement verbatim", async () => {
    render(<Privacy />);
    for (const clause of PRIVACY_STATEMENT) {
      expect(await screen.findByText(clause)).toBeTruthy();
    }
  });

  /** PR-2: every store in the inventory has a row. */
  it("renders a row for every store in the inventory", async () => {
    render(<Privacy />);
    for (const row of DATA_INVENTORY) {
      expect(await screen.findByRole("rowheader", { name: row.what })).toBeTruthy();
    }
  });

  /** ST-15: sizes are read from the running app, not hardcoded. */
  it("fills in the sizes it can actually measure", async () => {
    render(<Privacy />);
    expect(await screen.findByText("4.8 MB")).toBeTruthy(); // clipboard, 5_000_000 bytes
    expect(await screen.findByText("2.4 MB")).toBeTruthy(); // logs, 2_500_000 bytes
  });

  /** PR-3, KB-11: deleting everything confirms first. */
  it("confirms before deleting everything", async () => {
    render(<Privacy />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete everything Flux has stored" }));
    expect(screen.getByText(/Delete everything Flux has stored\? That is 412 clipboard entries/)).toBeTruthy();
    expect(wrote("clipboard_clear").length).toBe(0);
  });
});

describe("Diagnostics", () => {
  /** ST-16: all eight readings, from the mocked backends. */
  it("renders every ST-16 reading", async () => {
    render(<Diagnostics config={config()} update={vi.fn(async () => true)} />);

    expect(await screen.findByText("86 MB")).toBeTruthy(); // host working set
    expect(screen.getByText("114 MB")).toBeTruthy(); // webview
    expect(screen.getByText("200 MB")).toBeTruthy(); // total
    expect(screen.getByText("2.4 MB")).toBeTruthy(); // log size
    // No keystrokes have been recorded in this process, so the four latency
    // readings are dashes rather than zeroes: an empty ring buffer is not a
    // fast one.
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(3);
    expect(screen.getByText("0")).toBeTruthy(); // keystroke samples
  });

  /** ST-17: the build facts, including the config schema. */
  it("names the version, the schema and the catalogue size", async () => {
    render(<Diagnostics config={config({ schema: 2 })} update={vi.fn(async () => true)} />);
    expect(await screen.findByText("0.1.0")).toBeTruthy();
    expect(screen.getByText("2")).toBeTruthy();
    expect(await screen.findByText("2 entries")).toBeTruthy();
  });

  /** AU-2: the audio probe's answer, on the page it belongs to. */
  it("reports whether device switching is available", async () => {
    render(<Diagnostics config={config()} update={vi.fn(async () => true)} />);
    expect(await screen.findByText("available")).toBeTruthy();
    expect(screen.getByText("26100")).toBeTruthy();
  });

  /** QT-2: a refused blob is reported with the build and the length. */
  it("reports a toggle that refused to read, with the data needed to fix it", async () => {
    answers.toggles_diagnostics = [
      { toggle: "night_light", reason: "unknown layout", windows_build: 26100, blob_len: 37 },
    ];
    render(<Diagnostics config={config()} update={vi.fn(async () => true)} />);
    expect(await screen.findByText(/unknown layout/)).toBeTruthy();
    expect(screen.getByText(/build 26100, 37 bytes/)).toBeTruthy();
  });

  /** PA-50: the crash line, and only when there is an unacknowledged one. */
  it("shows the crash line once and dismisses it", async () => {
    answers.crash_notice = { at_ms: 1000, unacknowledged: true, count: 2 };
    render(<Diagnostics config={config()} update={vi.fn(async () => true)} />);

    expect(await screen.findByText(/Flux closed unexpectedly 2 times/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(wrote("acknowledge_crash").length).toBe(1));
    expect(wrote("acknowledge_crash")[0].args).toEqual({ atMs: 1000 });
  });

  it("says nothing when there is no unacknowledged crash", async () => {
    render(<Diagnostics config={config()} update={vi.fn(async () => true)} />);
    await screen.findByText("0.1.0");
    expect(screen.queryByText(/closed unexpectedly/)).toBeNull();
  });

  /** PA-46: the level takes effect without a restart. */
  it("changes the log level live", async () => {
    render(<Diagnostics config={config()} update={vi.fn(async () => true)} />);
    fireEvent.click(await screen.findByRole("radio", { name: /Everything/ }));
    await waitFor(() => expect(wrote("set_log_level").length).toBe(1));
    expect(wrote("set_log_level")[0].args).toEqual({ level: "trace" });
  });

  /** PA-51: all three actions are present. */
  it("offers copy, save and open-log-folder", async () => {
    render(<Diagnostics config={config()} update={vi.fn(async () => true)} />);
    expect(await screen.findByRole("button", { name: "Copy diagnostics" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save bundle…" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open log folder" })).toBeTruthy();
  });
});

describe("keyboard reach", () => {
  /**
   * AX-9: every interactive target is at least 24 CSS px in both axes.
   *
   * jsdom lays nothing out, so this asserts the *recipe* rather than the
   * rendered box: every control on these pages is built from `controls.tsx`,
   * whose switch is `h-6 w-11`, whose buttons are `h-8`+ and whose fields are
   * `h-10`. What this can check is that nothing reached for a smaller utility.
   */
  it("uses no sub-24px height utility on a settings control", async () => {
    const { container } = render(
      <Snippets config={config()} update={vi.fn(async () => true)} />,
    );
    await screen.findByRole("switch", { name: "Expand snippets as I type" });
    for (const el of container.querySelectorAll("button, input, select, textarea")) {
      const classes = el.className;
      if (typeof classes !== "string") continue;
      expect(/\bh-[0-5]\b/.test(classes)).toBe(false);
    }
  });
});

/**
 * Kept out of the suites above: every page on this rail applies live through a
 * command, and none of them writes `set_config` behind the caller's back.
 */
describe("the write path", () => {
  it("never writes the config from a page that owns a command instead", async () => {
    render(<Clipboard config={config()} />);
    await screen.findByText("412");
    await act(async () => {});
    expect(wrote("set_config")).toEqual([]);
  });
});
