// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Clipboard from "./Clipboard";
import Diagnostics from "./Diagnostics";
import General from "./General";
import Privacy, { DATA_INVENTORY, PRIVACY_STATEMENT } from "./Privacy";
import Search from "./Search";
import Appearance from "./Appearance";
import Snippets, { previewBody, triggerCollision, triggerProblem } from "./Snippets";
import {
  editSnippetInSettings,
  peekSettingsSnippet,
  setSettingsOpener,
  takeSettingsSnippet,
} from "../../lib/openView";
import Windows from "./Windows";
import { SECTIONS } from "../../views/Settings";
import { unreachableClickables } from "../../lib/a11y/sweep";
import type { FluxConfig, Snippet, UserTheme } from "../../lib/commands";
import { PERF_FIELDS, perfField } from "../../lib/perf/report";
import { themeHash } from "../../lib/themeStatus";

/** A field label is prose, so it is matched literally rather than as a pattern. */
const escapeForRegExp = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/gu, (match) => `\\${match}`);

/**
 * One fake backend for all nine pages.
 *
 * Keyed on the command name rather than mocked per test, because what these
 * tests are actually asserting is that each control reads the config it was
 * given and writes the field the requirement names — and a per-test mock of
 * eight commands buries that in setup.
 */
const answers: Record<string, unknown> = {};
/** Commands that reject, with the string Rust would have sent back. */
const rejections: Record<string, string> = {};
const calls: Array<{ cmd: string; args: unknown }> = [];

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: unknown) => {
    calls.push({ cmd, args });
    if (cmd in rejections) throw rejections[cmd];
    if (cmd in answers) return answers[cmd];
    return null;
  },
}));

/**
 * The failure strip, as a spy.
 *
 * Every one of these pages reports a refused command through `notify`, and what
 * these tests are about is the words the user reads — so the strip's own
 * rendering is somebody else's suite and this is the message.
 */
const notified = vi.hoisted(() => vi.fn<(message: string) => void>());
vi.mock("../../lib/notify", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/notify")>()),
  useNotify: () => notified,
}));

vi.mock("../../lib/autostart", () => ({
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
    safe_mode_hotkey: "",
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
    weather_connect: false,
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
    sidebar: [],
    quick_toggles_experimental: false,
    dark_mode_apps_only: false,
    quicklook_space_always: false,
    snippets_expand_enabled: false,
    snippets_exclude: [],
    snippets_exclude_is_allowlist: false,
    high_contrast: "auto",
    clipboard_store_images: true,
    clipboard_store_files: true,
    clipboard_max_items: 10_000,
    show_over_fullscreen: false,
    launcher_follows_widgets: false,
    sources: { apps: true, windows: true, settings: true, snippets: true, web: true },
    ...over,
  }) as FluxConfig;

beforeEach(() => {
  calls.length = 0;
  notified.mockClear();
  for (const key of Object.keys(answers)) delete answers[key];
  for (const key of Object.keys(rejections)) delete rejections[key];
  answers.get_hotkey_status = { state: 'registered' };
  answers.named_hotkey_status = { clipboard: { state: 'registered' }, audio_cycle: { state: 'registered' } };
  answers.get_settings_index = [{ id: "a" }, { id: "b" }];
  // General's audio and toggle controls read these on mount; a machine with
  // neither is the shape the fake has to answer with, not `null`.
  answers.list_audio_devices = { endpoints: [], switching_available: true };
  answers.list_toggles = [];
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
    commit: "abc123def456",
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
  answers.log_tail = ["one line", "another line"];
  answers.capture_diagnostics = {
    wgc_available: true,
    border_suppression: false,
    // Deliberately not 2: the schema on this page is also 2, and a count that
    // collides with another reading makes the assertion about neither.
    failures: 7,
  };
  answers.network_policy = {
    updater_origin: "https://github.com",
    hosts: ["github.com", "www.google.com", "api.open-meteo.com"],
    outbound: [
      {
        id: "updater",
        what: "Checks whether there is a new version of Flux",
        when: "Only while update checks are on, which you can turn off",
        hosts: ["github.com"],
        user_initiated: false,
      },
      {
        id: "weather",
        what: "Asks Open-Meteo where your place is and what the weather there is",
        when: "Only while the weather card is on and you have set a place",
        hosts: ["api.open-meteo.com"],
        user_initiated: true,
      },
    ],
  };
  answers.data_inventory = INVENTORY_ANSWER;
  answers.wipe_all_data = {
    removed: ["Clipboard history"],
    failed: [],
    config: config({ accent: "amber", pins: [] }),
  };
  // Forward slashes in the fixtures: what these assert is that the path the
  // picker returned is the path the writer was handed, and a backslash would
  // only add escaping noise to every line that mentions it.
  answers.pick_bundle_path = BUNDLE_PATH;
  answers.copy_diagnostics = "# Flux diagnostics\n\nversion 0.1.0";
  answers.save_diagnostics_bundle = BUNDLE_PATH;
  answers.reset_config = config();
});

afterEach(() => {
  cleanup();
  // SI-17's cell is a module global, like the copy sink: a test that staged one
  // and never rendered the page would leave it for the next file.
  takeSettingsSnippet();
  setSettingsOpener(null);
});

const wrote = (cmd: string) => calls.filter((c) => c.cmd === cmd);

/** A snippet with every field the store carries, for the tests that need two. */
const blankSnippet: Snippet = {
  id: "",
  trigger: "",
  name: "",
  body: "",
  case_sensitive: false,
  word_boundary: true,
  enabled: true,
  created_ms: 0,
  last_used_ms: 0,
  use_count: 0,
};

/**
 * What `data_inventory` returns, in the shape Rust's `DataEntry` has.
 *
 * Every id `DATA_INVENTORY` carries prose for, so the join the page performs is
 * exercised on a complete pair rather than on a convenient subset.
 */
const INVENTORY_ANSWER = Object.keys(DATA_INVENTORY).map((id, i) => ({
  id,
  what: `Store ${id}`,
  path: `C:/data/${id}`,
  bytes: (i + 1) * 1_000_000,
  exists: true,
}));

/** Where the picker says the bundle is going. */
const BUNDLE_PATH = "C:/Users/me/flux.zip";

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

    for (const label of ["launcher shortcut", "clipboard shortcut", "audio-cycle shortcut", "safe-mode shortcut"]) {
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

  /** The safe-mode row ships unbound and has no fallback to offer. */
  it("offers no fallback for the safe-mode shortcut", async () => {
    answers.named_hotkey_status = {
      clipboard: { state: 'registered' },
      audio_cycle: { state: 'registered' },
      safe_mode: { state: 'taken', reason: 'Another app already owns this shortcut.' },
    };
    render(<General config={config({ safe_mode_hotkey: "Ctrl+Alt+S" })} update={vi.fn(async () => true)} apps={[]} />);
    expect(await screen.findByText(/The safe-mode shortcut is not registered/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /instead/ })).toBeNull();
  });

  /** KB-3: an unbound shortcut says so and offers the KB-1 fallback. */
  it("offers the fallback when a shortcut is not registered", async () => {
    // Audio cycle lost the race to another app (PA-35's `taken`).
    answers.named_hotkey_status = {
      clipboard: { state: 'registered' },
      audio_cycle: {
        state: 'taken',
        reason:
          'Another app already owns this shortcut. Flux cannot take it while that app is running.',
      },
    };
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

  /** AU-3: the third of the three fields no control could write before T18. */
  it("writes the communications-device setting", async () => {
    const update = vi.fn(async () => true);
    render(<General config={config()} update={update} apps={[]} />);

    const toggle = await screen.findByRole("switch", { name: "Keep the communications device" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    expect(update).toHaveBeenCalledWith({ audio_keep_comms_device: true });
  });

  /**
   * AU-5: the favourites list writes `audio_favourites`, and it offers only
   * devices `list_audio_devices` answered with. A favourite is an `IMMDevice`
   * id nobody types, so a list that took free text could save a device that is
   * not on the machine and the shortcut would step over it forever.
   */
  it("offers only real output devices, and writes them as favourites", async () => {
    answers.list_audio_devices = {
      switching_available: true,
      endpoints: [
        {
          id: "{speakers}",
          name: "Speakers",
          adapter: "Realtek",
          direction: "render",
          default_console: true,
          default_multimedia: true,
          default_communications: true,
        },
        {
          id: "{headset}",
          name: "Headset",
          adapter: "",
          direction: "render",
          default_console: false,
          default_multimedia: false,
          default_communications: false,
        },
        {
          id: "{mic}",
          name: "Microphone",
          adapter: "",
          direction: "capture",
          default_console: false,
          default_multimedia: false,
          default_communications: false,
        },
      ],
    };
    const update = vi.fn(async () => true);
    render(<General config={config()} update={update} apps={[]} />);

    const picker = (await screen.findByRole("combobox", {
      name: "Add to Audio favourites",
    })) as HTMLSelectElement;
    await waitFor(() => expect(picker.options.length).toBe(3));
    const offered = [...picker.options].map((option) => option.value);
    // The placeholder, the two outputs, and no capture device: sound does not
    // move to a microphone.
    expect(offered).toEqual(["", "{speakers}", "{headset}"]);

    fireEvent.change(picker, { target: { value: "{headset}" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(update).toHaveBeenCalledWith({ audio_favourites: ["{headset}"] });
  });

  /** A favourite is shown by its name; removing it writes the shorter list. */
  it("shows a favourite by name and removes it", async () => {
    answers.list_audio_devices = {
      switching_available: true,
      endpoints: [
        {
          id: "{headset}",
          name: "Headset",
          adapter: "",
          direction: "render",
          default_console: false,
          default_multimedia: false,
          default_communications: false,
        },
      ],
    };
    const update = vi.fn(async () => true);
    render(
      <General
        config={config({ audio_favourites: ["{headset}"] })}
        update={update}
        apps={[]}
      />,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Remove Headset from Audio favourites" }),
    );
    expect(update).toHaveBeenCalledWith({ audio_favourites: [] });
  });

  /**
   * AU-5 cycles the favourites in list order, so the order is a setting and not
   * an accident of the sequence they were added in.
   *
   * Up and Down buttons rather than a drag, for the reason `QuickToggleOrder`
   * gives: AX-8 asks that every control be operable from the keyboard, and a
   * drag handle is the one interaction that is not.
   */
  it("moves a favourite up the cycle order", async () => {
    answers.list_audio_devices = {
      switching_available: true,
      endpoints: [
        {
          id: "{speakers}",
          name: "Speakers",
          adapter: "",
          direction: "render",
          default_console: true,
          default_multimedia: true,
          default_communications: true,
        },
        {
          id: "{headset}",
          name: "Headset",
          adapter: "",
          direction: "render",
          default_console: false,
          default_multimedia: false,
          default_communications: false,
        },
      ],
    };
    const update = vi.fn(async () => true);
    render(
      <General
        config={config({ audio_favourites: ["{speakers}", "{headset}"] })}
        update={update}
        apps={[]}
      />,
    );

    const up = await screen.findByRole("button", { name: "Move Headset up in Audio favourites" });
    // The first row cannot go up, and the last cannot go down: the ends of the
    // list are where a move that does nothing would otherwise be offered.
    expect(
      (screen.getByRole("button", { name: "Move Speakers up in Audio favourites" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.click(up);
    expect(update).toHaveBeenCalledWith({ audio_favourites: ["{headset}", "{speakers}"] });
  });

  /**
   * The select says which of three things it is: still reading, nothing left to
   * add, or pick one. The list's own empty note is about the favourites below
   * it and says nothing useful in the field that adds one.
   */
  it("says the devices are still being read, then what is left to add", async () => {
    let answer: (devices: unknown) => void = () => {};
    answers.list_audio_devices = new Promise((resolve) => {
      answer = resolve;
    });
    const update = vi.fn(async () => true);
    render(<General config={config()} update={update} apps={[]} />);

    const picker = (await screen.findByRole("combobox", {
      name: "Add to Audio favourites",
    })) as HTMLSelectElement;
    expect(picker.options[0].textContent).toBe("Reading the devices…");

    await act(async () => {
      answer({
        switching_available: true,
        endpoints: [
          {
            id: "{headset}",
            name: "Headset",
            adapter: "",
            direction: "render",
            default_console: false,
            default_multimedia: false,
            default_communications: false,
          },
        ],
      });
    });
    await waitFor(() => expect(picker.options.length).toBe(2));
    expect(picker.options[0].textContent).toBe("Choose a device");
  });

  /**
   * AU-5: a favourite whose device is not plugged in reads as a device, not as
   * an id. `list_audio_devices` only answers with what is connected, so a
   * favourite chosen from a headset that is now unplugged has no name to draw,
   * and the raw `IMMDevice` id is not something a user can recognise.
   */
  it("shows an unplugged favourite as not connected", async () => {
    answers.list_audio_devices = { switching_available: true, endpoints: [] };
    const unplugged = "{0.0.0.00000000}.{9f3a1c72-4d51-4a0e-b0d1-6f2e8a7c4b19}";
    const update = vi.fn(async () => true);
    render(
      <General config={config({ audio_favourites: [unplugged] })} update={update} apps={[]} />,
    );

    const row = await screen.findByText(/^Not connected \(/u);
    expect(row.textContent).not.toBe(`Not connected (${unplugged})`);
    expect(screen.queryByText(unplugged)).toBeNull();

    // Still removable: a favourite that cannot resolve is kept, not dropped, so
    // the only way out of the list is the button.
    fireEvent.click(
      screen.getByRole("button", {
        name: `Remove ${row.textContent} from Audio favourites`,
      }),
    );
    expect(update).toHaveBeenCalledWith({ audio_favourites: [] });
  });

  /**
   * QT-1: the order picker writes `quick_toggles`.
   *
   * Order and nothing else. `in_draw_order` drops nothing, so a toggle this
   * list does not name still draws after the ones it does, which is what stops
   * an older config from hiding a newer build's toggle.
   */
  it("writes the quick-toggle draw order", async () => {
    answers.list_toggles = [
      { id: "wifi", label: "Wi-Fi", group: "radio", on: true, available: true, unavailable_reason: null },
      {
        id: "bluetooth",
        label: "Bluetooth",
        group: "radio",
        on: false,
        available: true,
        unavailable_reason: null,
      },
      {
        id: "dark_mode",
        label: "Dark mode",
        group: "appearance",
        on: false,
        available: true,
        unavailable_reason: null,
      },
    ];
    const update = vi.fn(async () => true);
    render(
      <General
        config={config({ quick_toggles: ["wifi", "bluetooth", "dark_mode"] })}
        update={update}
        apps={[]}
      />,
    );

    const down = await screen.findByRole("button", { name: "Move Wi-Fi down" });
    fireEvent.click(down);
    expect(update).toHaveBeenCalledWith({ quick_toggles: ["bluetooth", "wifi", "dark_mode"] });

    fireEvent.click(screen.getByRole("button", { name: "Move Dark mode up" }));
    expect(update).toHaveBeenCalledWith({ quick_toggles: ["wifi", "dark_mode", "bluetooth"] });
  });

  /**
   * QT-1: a reorder keeps the ids this build does not offer.
   *
   * The picker can only draw toggles `list_toggles` named, so a config written
   * by a build that had one this one does not carries an id with no row. It is
   * not the user's to lose: the saved order is what a later build reads back.
   */
  it("keeps a toggle the build does not offer when the order is changed", async () => {
    answers.list_toggles = [
      {
        id: "wifi",
        label: "Wi-Fi",
        group: "radio",
        on: true,
        available: true,
        unavailable_reason: null,
      },
      {
        id: "dark_mode",
        label: "Dark mode",
        group: "appearance",
        on: false,
        available: true,
        unavailable_reason: null,
      },
    ];
    const update = vi.fn(async () => true);
    render(
      <General
        config={config({ quick_toggles: ["wifi", "bluetooth", "dark_mode"] })}
        update={update}
        apps={[]}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Move Wi-Fi down" }));
    expect(update).toHaveBeenCalledWith({
      quick_toggles: ["dark_mode", "bluetooth", "wifi"],
    });
  });

  /** PA-38: the guard's opt-out, drawn off and writing the field it names. */
  it("writes the full-screen opt-out", async () => {
    const update = vi.fn(async () => true);
    render(<General config={config()} update={update} apps={[]} />);

    const toggle = await screen.findByRole("switch", { name: "Show over full-screen games" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    expect(update).toHaveBeenCalledWith({ show_over_fullscreen: true });
  });

  /**
   * PA-29's owner ruling: six cards at once, and the seventh switch says why.
   *
   * The widget layer costs about 11.4 MB resident per card, so all nine read
   * around 240 MB against PA-29's 200 MB hard fail. The picker is the place a
   * person meets the cap, so the switch they cannot use has to carry the
   * reason rather than simply refusing to move.
   */
  it("refuses the seventh card and says why (PA-29)", async () => {
    const update = vi.fn(async () => true);
    const six = ["clock", "weather", "system", "launch", "recent", "audio"];
    render(<General config={config({ widget_cards: six })} update={update} apps={[]} />);

    const seventh = await screen.findByRole("switch", { name: "To-do" });
    expect(seventh.getAttribute("aria-disabled")).toBe("true");

    // The reason is a real element the switch points at, not a title attribute:
    // `aria-describedby` is what a screen reader reads after the label.
    const describedBy = seventh.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toContain(
      "Six cards at once keeps Flux under its memory budget",
    );

    fireEvent.click(seventh);
    expect(update).not.toHaveBeenCalled();

    // A card that is already on stays switchable: the cap is on turning one
    // more on, not on changing your mind about the six you have.
    fireEvent.click(await screen.findByRole("switch", { name: "Clock" }));
    expect(update).toHaveBeenCalledWith({
      widget_cards: ["weather", "system", "launch", "recent", "audio"],
    });
  });

  /** The cap is a ceiling, not a setting: the two cards Flux ships with are
   *  nowhere near it, and nothing on the picker is refused at that count. */
  it("leaves the default two cards alone (PA-29)", async () => {
    const update = vi.fn(async () => true);
    render(
      <General config={config({ widget_cards: ["clock", "system"] })} update={update} apps={[]} />,
    );

    const tasks = await screen.findByRole("switch", { name: "To-do" });
    expect(tasks.getAttribute("aria-disabled")).toBe(null);
    expect(tasks.getAttribute("aria-describedby")).toBe(null);

    fireEvent.click(tasks);
    expect(update).toHaveBeenCalledWith({ widget_cards: ["clock", "system", "tasks"] });
  });

  /** PR-8's owner ruling: the field the place is typed into names both halves
   *  of the request and how to stop it, in the statement's own words. */
  it("says what the weather place costs, at the field", async () => {
    render(
      <General
        config={config({ widget_cards: ["weather"] })}
        update={vi.fn(async () => true)}
        apps={[]}
      />,
    );

    expect(
      await screen.findByText(
        /Flux asks Open-Meteo where that place is and what the weather there is; clearing this box stops both\./,
      ),
    ).toBeTruthy();
  });

  /** The card asks before it goes online; Settings is where that answer is
   *  seen and taken back, and it never offers to give it. */
  it("shows the weather connection and lets the user take it back", async () => {
    const update = vi.fn(async () => true);
    const { rerender } = render(
      <General
        config={config({ widget_cards: ["weather"], weather_place: "Leeds" })}
        update={update}
        apps={[]}
      />,
    );
    expect(await screen.findByText(/Not connected\. The weather card asks/)).toBeTruthy();
    expect(screen.queryByText("Disconnect")).toBeNull();

    rerender(
      <General
        config={config({ widget_cards: ["weather"], weather_place: "Leeds", weather_connect: true })}
        update={update}
        apps={[]}
      />,
    );
    expect(screen.getByText("Connected to Open-Meteo.")).toBeTruthy();
    fireEvent.click(screen.getByText("Disconnect"));
    expect(update).toHaveBeenCalledWith({ weather_connect: false });
  });

  /**
   * PR-8: the place is saved once the typing stops, not once per keystroke.
   *
   * The write is what the weather card watches, and the card turns a place name
   * into a geocoding request — so a save per keystroke was nine requests naming
   * where the user lives, eight of them for names they were passing through.
   */
  it("saves the weather place once the typing has stopped", async () => {
    vi.useFakeTimers();
    try {
      const update = vi.fn(async () => true);
      render(
        <General config={config({ widget_cards: ["weather"] })} update={update} apps={[]} />,
      );

      const field = screen.getByPlaceholderText("Vancouver");
      for (const place of [
        "V",
        "Va",
        "Van",
        "Vanc",
        "Vanco",
        "Vancou",
        "Vancouv",
        "Vancouve",
        "Vancouver",
      ]) {
        fireEvent.change(field, { target: { value: place } });
        // The field stays the user's: every keystroke is on screen at once.
        expect((field as HTMLInputElement).value).toBe(place);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(100);
        });
      }
      expect(update).not.toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(update.mock.calls).toEqual([[{ weather_place: "Vancouver" }]]);
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * The wait is not a licence to lose the edit. `Settings` unmounts the page on
   * a section change, so typing the last character and clicking another
   * section inside the half-second used to drop what was typed.
   */
  it("saves a pending weather place when the page goes away", async () => {
    vi.useFakeTimers();
    try {
      const update = vi.fn(async () => true);
      const { unmount } = render(
        <General config={config({ widget_cards: ["weather"] })} update={update} apps={[]} />,
      );

      fireEvent.change(screen.getByPlaceholderText("Vancouver"), {
        target: { value: "Vancouver" },
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(update).not.toHaveBeenCalled();

      unmount();
      expect(update.mock.calls).toEqual([[{ weather_place: "Vancouver" }]]);

      // The timer went down with the page; the flush is the only write.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(update.mock.calls).toEqual([[{ weather_place: "Vancouver" }]]);
    } finally {
      vi.useRealTimers();
    }
  });

  /** Leaving the field is the user saying they are done typing in it. */
  it("saves the weather place on blur rather than waiting out the timer", async () => {
    vi.useFakeTimers();
    try {
      const update = vi.fn(async () => true);
      render(<General config={config({ widget_cards: ["weather"] })} update={update} apps={[]} />);

      const field = screen.getByPlaceholderText("Vancouver");
      fireEvent.change(field, { target: { value: "Vancouver" } });
      fireEvent.blur(field);
      expect(update.mock.calls).toEqual([[{ weather_place: "Vancouver" }]]);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(update.mock.calls).toEqual([[{ weather_place: "Vancouver" }]]);
    } finally {
      vi.useRealTimers();
    }
  });

  /** A write the timer already made is not made again by the unmount. */
  it("does not write the weather place twice when the timer already fired", async () => {
    vi.useFakeTimers();
    try {
      const update = vi.fn(async () => true);
      const { unmount } = render(
        <General config={config({ widget_cards: ["weather"] })} update={update} apps={[]} />,
      );

      fireEvent.change(screen.getByPlaceholderText("Vancouver"), {
        target: { value: "Vancouver" },
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      expect(update.mock.calls).toEqual([[{ weather_place: "Vancouver" }]]);

      unmount();
      expect(update.mock.calls).toEqual([[{ weather_place: "Vancouver" }]]);
    } finally {
      vi.useRealTimers();
    }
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

  /**
   * ST-12's export, through a picker and a Rust write.
   *
   * It was a blob URL revoked in the tick it was created, which races the
   * WebView's own fetch of the blob: the file arrived or silently did not,
   * depending on scheduling. Nothing about that was observable from a test,
   * which is part of why it survived.
   */
  it("writes the export to the path the picker returned", async () => {
    answers.pick_snippets_export_path = "C:\\Users\\me\\Desktop\\flux-snippets.json";
    answers.write_snippets_export = "C:\\Users\\me\\Desktop\\flux-snippets.json";
    render(<Snippets config={config()} update={vi.fn(async () => true)} />);

    fireEvent.click(await screen.findByRole("button", { name: "Export…" }));

    await waitFor(() =>
      expect(calls.some((c) => c.cmd === "write_snippets_export")).toBe(true),
    );
    expect(calls.find((c) => c.cmd === "write_snippets_export")!.args).toEqual({
      path: "C:\\Users\\me\\Desktop\\flux-snippets.json",
    });
    expect(
      await screen.findByText(
        "Snippets written to C:\\Users\\me\\Desktop\\flux-snippets.json",
      ),
    ).toBeTruthy();
    expect(notified).not.toHaveBeenCalled();
  });

  /** A cancelled picker is an answer: nothing is written and nothing is said. */
  it("writes nothing when the picker is cancelled", async () => {
    answers.pick_snippets_export_path = null;
    render(<Snippets config={config()} update={vi.fn(async () => true)} />);

    fireEvent.click(await screen.findByRole("button", { name: "Export…" }));

    await waitFor(() =>
      expect(calls.some((c) => c.cmd === "pick_snippets_export_path")).toBe(true),
    );
    expect(calls.some((c) => c.cmd === "write_snippets_export")).toBe(false);
    expect(notified).not.toHaveBeenCalled();
  });

  /** A write that failed says so, with Rust's reason in it. */
  it("names the reason when the write fails", async () => {
    answers.pick_snippets_export_path = "D:\\gone\\flux-snippets.json";
    rejections.write_snippets_export = "could not write D:\\gone\\flux-snippets.json: not found";
    render(<Snippets config={config()} update={vi.fn(async () => true)} />);

    fireEvent.click(await screen.findByRole("button", { name: "Export…" }));

    await waitFor(() =>
      expect(notified).toHaveBeenCalledWith(
        "The snippets could not be exported — could not write D:\\gone\\flux-snippets.json: not found",
      ),
    );
  });

  /**
   * SI-17 / KB-8: `Shift+Enter` on a snippet row opens this page *on* that
   * snippet. The overlay stages the id and swaps the view; this is the half
   * that has to land the user on the row they asked for.
   */
  describe("a deep-linked snippet (SI-17)", () => {
    const two: Snippet[] = [
      { ...blankSnippet, id: "sn-1", name: "Signature", trigger: ";sig" },
      { ...blankSnippet, id: "sn-2", name: "Address", trigger: ";addr" },
    ];

    it("selects, scrolls to and focuses the staged row", async () => {
      answers.snippets_list = two;
      setSettingsOpener(() => {});
      editSnippetInSettings("sn-2");
      setSettingsOpener(null);
      // Settings reads the cell to choose its opening page, and leaves it for
      // the page itself to consume.
      expect(peekSettingsSnippet()).toBe("sn-2");

      render(<Snippets config={config()} update={vi.fn(async () => true)} />);

      const row = await screen.findByRole("button", { name: /Address/ });
      await waitFor(() => expect(row.getAttribute("aria-current")).toBe("true"));
      // The next key the user presses has to address the row they asked for.
      expect(document.activeElement).toBe(row);
      // The editor is open on it, not on the first snippet in the list.
      expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Address");
      // Consumed: a later visit must not re-select a row the user has since
      // navigated away from.
      expect(peekSettingsSnippet()).toBeNull();
    });

    it("says so when the snippet was deleted between the keystroke and the page", async () => {
      answers.snippets_list = two;
      setSettingsOpener(() => {});
      editSnippetInSettings("sn-gone");
      setSettingsOpener(null);

      render(<Snippets config={config()} update={vi.fn(async () => true)} />);

      await waitFor(() =>
        expect(notified).toHaveBeenCalledWith("That snippet is no longer there."),
      );
    });

    it("opens on General when nothing was staged", () => {
      expect(peekSettingsSnippet()).toBeNull();
    });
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
    render(<Privacy update={vi.fn(async () => true)} />);
    for (const clause of PRIVACY_STATEMENT) {
      expect(await screen.findByText(clause)).toBeTruthy();
    }
  });

  /** PR-2: every row the backend walked is rendered, with its prose. */
  it("renders a row for every store the backend reports", async () => {
    render(<Privacy update={vi.fn(async () => true)} />);
    for (const row of INVENTORY_ANSWER) {
      expect(await screen.findByRole("rowheader", { name: row.what })).toBeTruthy();
    }
    // And the one row that is not on this machine, which is never walked.
    expect(screen.getByRole("rowheader", { name: "Diagnostics you export" })).toBeTruthy();
  });

  /**
   * PR-2 / ST-15: every path and size is read at render, not hardcoded.
   *
   * The page holds prose only. Asserting that the paths on screen are the ones
   * the command returned is what keeps a second copy of the table from growing
   * back in this file — a hardcoded path would not match the fixture.
   */
  it("shows the paths and sizes the backend measured", async () => {
    render(<Privacy update={vi.fn(async () => true)} />);
    expect(await screen.findByText("C:/data/config")).toBeTruthy();
    expect(screen.getByText("C:/data/clipboard")).toBeTruthy();
    // 1_000_000 bytes for the first row, formatted by the shared helper.
    expect(screen.getByText("977 KB")).toBeTruthy();
  });

  /** ST-15: the network line names the updater's origin. */
  it("states the network policy with the updater's origin", async () => {
    render(<Privacy update={vi.fn(async () => true)} />);
    expect(await screen.findByText("https://github.com")).toBeTruthy();
  });

  /** PR-3, KB-11: deleting everything confirms first, and names the counts. */
  it("confirms before deleting everything", async () => {
    render(<Privacy update={vi.fn(async () => true)} />);
    await screen.findByText("C:/data/config");
    fireEvent.click(screen.getByRole("button", { name: "Delete everything Flux has stored" }));
    expect(screen.getByText(/Delete everything Flux has stored\?/)).toBeTruthy();
    expect(screen.getByText(/including 412 clipboard entries/)).toBeTruthy();
    expect(wrote("wipe_all_data").length).toBe(0);
  });

  /** PR-3: confirming calls the one command that removes every row. */
  it("deletes everything through wipe_all_data", async () => {
    render(<Privacy update={vi.fn(async () => true)} />);
    await screen.findByText("C:/data/config");
    fireEvent.click(screen.getByRole("button", { name: "Delete everything Flux has stored" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete everything" }));
    await waitFor(() => expect(wrote("wipe_all_data").length).toBe(1));
  });

  /**
   * PR-3: the defaults Rust wrote have to reach the running app, or the next
   * write of any kind merges onto the settings that were just deleted and puts
   * them straight back on disk.
   */
  it("leaves the app holding the defaults, not the settings it deleted", async () => {
    let current = config({ pins: ["C:/pinned.exe"], opacity: 0.42 });
    const update = vi.fn(async (patch: Partial<FluxConfig>) => {
      current = { ...current, ...patch };
      return true;
    });
    render(<Privacy update={update} />);
    await screen.findByText("C:/data/config");
    fireEvent.click(screen.getByRole("button", { name: "Delete everything Flux has stored" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete everything" }));
    await waitFor(() => expect(update).toHaveBeenCalled());

    // The patch a later control would send, merged onto what the app now holds.
    await act(async () => void (await update({ surface: "solid" })));
    expect(current.pins).toEqual([]);
    expect(current.opacity).toBe(config().opacity);
    expect(current.surface).toBe("solid");
  });

  /**
   * PR-3's other half: a wipe that could not run is the one failure this
   * button may not have swallow, so the reason Rust gave is the reason shown.
   */
  it("names the reason when the wipe itself fails", async () => {
    rejections.wipe_all_data = "no local data directory";
    render(<Privacy update={vi.fn(async () => true)} />);
    await screen.findByText("C:/data/config");
    fireEvent.click(screen.getByRole("button", { name: "Delete everything Flux has stored" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete everything" }));

    await waitFor(() => expect(notified).toHaveBeenCalled());
    expect(notified).toHaveBeenCalledWith(
      "Not everything could be deleted — no local data directory",
    );
  });

  /** PR-8: the list of outbound requests says it is still being read, the way
   *  the inventory above it says it is still measuring. */
  it("says the policy is being read before it has one", async () => {
    let answer: (policy: unknown) => void = () => {};
    answers.network_policy = new Promise((resolve) => {
      answer = resolve;
    });
    render(<Privacy update={vi.fn(async () => true)} />);

    expect(await screen.findByText("Reading the network policy…")).toBeTruthy();
    await act(async () => answer(null));
  });

  /**
   * PR-8's other half: a card that renders nothing where the outbound requests
   * belong reads as "there are none", which is the one wrong answer this page
   * may not give.
   */
  it("says so when the policy could not be read at all", async () => {
    rejections.network_policy = "no policy";
    render(<Privacy update={vi.fn(async () => true)} />);

    expect(
      await screen.findByText(/The network policy could not be read, so this list is not/),
    ).toBeTruthy();
    expect(screen.queryByText("Reading the network policy…")).toBeNull();
  });

  /** ST-15: "Open the data folder" is the data root, not the log folder. */
  it("opens the data folder rather than the log folder", async () => {
    render(<Privacy update={vi.fn(async () => true)} />);
    fireEvent.click(await screen.findByRole("button", { name: "Open the data folder" }));
    await waitFor(() => expect(wrote("open_data_folder").length).toBe(1));
    expect(wrote("open_log_folder")).toEqual([]);
  });
});

describe("Diagnostics", () => {
  /** ST-16 and ST-18: the readings, and the field list they are drawn from. */
  it("renders every ST-16 reading", async () => {
    render(<Diagnostics config={config()} update={vi.fn(async () => true)} />);

    expect(await screen.findByText("86 MB")).toBeTruthy(); // host working set
    expect(screen.getByText("114 MB")).toBeTruthy(); // webview
    // The UI-tree row comes from `PERF_FIELDS` now, so it wears the fixture's
    // own formatting rather than the panel's — one formatter, ST-18's point.
    expect(screen.getByText("200.3 MB")).toBeTruthy();
    expect(screen.getByText("2.4 MB")).toBeTruthy(); // log size
    expect(screen.getByText("0")).toBeTruthy(); // keystroke samples
  });

  /**
   * The PA-29 review: the panel's live number is its own field.
   *
   * The panel reads private commit, with the overlay open and a settings page
   * rendered; PA-29's budget is written in idle resident bytes and is the
   * release script's to fill. So the live total lands on the commit row and
   * the budgeted row says a harness owes it a number.
   */
  it("binds the live commit total to its own field, not to PA-29's budget", async () => {
    render(<Diagnostics config={config()} update={vi.fn(async () => true)} />);
    await screen.findByText("86 MB");

    const value = (label: string) =>
      screen.getByText(new RegExp(escapeForRegExp(label))).parentElement?.lastElementChild
        ?.textContent;

    expect(value(perfField("live_memory_ui_tree_commit_bytes").label)).toBe("200.3 MB");
    const idle = perfField("idle_memory_ui_tree_bytes");
    expect(value(idle.label)).toBe(idle.absent);
  });

  /**
   * ST-18's other half: "the readout's fields and the site's claims are
   * generated from one fixture".
   *
   * Every `PERF_FIELDS` label appears, and a field this session cannot measure
   * says why rather than showing a zero (RL-1). Asserted over the list rather
   * than over a copy of it, so a field added to the fixture has to appear here
   * or this fails.
   */
  it("draws the Performance card from PERF_FIELDS", async () => {
    render(<Diagnostics config={config()} update={vi.fn(async () => true)} />);
    await screen.findByText("86 MB");
    for (const field of PERF_FIELDS) {
      expect(screen.getAllByText(new RegExp(escapeForRegExp(field.label))).length, field.name)
        .toBeGreaterThan(0);
    }
    // 0.2 ships neither, and the card says so instead of leaving them out.
    expect(screen.getByText("no helper")).toBeTruthy();
    expect(screen.getByText("no file index")).toBeTruthy();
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

  /** ST-17's Capture row. */
  it("reports WGC, border suppression and the failure count", async () => {
    render(<Diagnostics config={config()} update={vi.fn(async () => true)} />);
    expect(await screen.findByText("supported")).toBeTruthy();
    // PA-24: border suppression is a flat no on an unpackaged build, and the
    // row says so rather than leaving it out.
    expect(screen.getByText("no")).toBeTruthy();
    expect(screen.getByText("7")).toBeTruthy();
  });

  /** ST-17's Logs row: the last 200 lines, in-app. */
  it("shows the recent log lines it was handed", async () => {
    render(<Diagnostics config={config()} update={vi.fn(async () => true)} />);
    const pre = await screen.findByLabelText("The last 200 log lines");
    expect(pre.textContent).toContain("one line");
    expect(pre.textContent).toContain("another line");
    expect(wrote("log_tail")[0].args).toEqual({ lines: 200 });
  });

  /** ST-17's Config row: the real path, the schema and the backup. */
  it("names the config file, its schema and its backup", async () => {
    render(<Diagnostics config={config({ schema: 2 })} update={vi.fn(async () => true)} />);
    expect(await screen.findByText("C:/data/config")).toBeTruthy();
    expect(screen.getByText("C:/data/config.bak")).toBeTruthy();
  });

  /** ST-17's two rows this build cannot substantiate, worded as such. */
  it("says the helper is not installed and the index is the fallback", async () => {
    render(<Diagnostics config={config()} update={vi.fn(async () => true)} />);
    expect(await screen.findByText("not installed (Horizon 2)")).toBeTruthy();
    expect(screen.getByText("Windows Search fallback only (0.3)")).toBeTruthy();
  });

  /** ST-17's Reset row: confirm first, then one command. */
  it("resets every setting behind a confirm", async () => {
    const update = vi.fn(async () => true);
    render(<Diagnostics config={config()} update={update} />);
    fireEvent.click(await screen.findByRole("button", { name: "Reset all settings" }));
    expect(wrote("reset_config").length).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Reset everything" }));
    await waitFor(() => expect(wrote("reset_config").length).toBe(1));
    // The value Rust wrote is pushed back through the one write queue, or the
    // app would keep the settings that are no longer on disk.
    await waitFor(() => expect(update).toHaveBeenCalled());
  });

  /** ST-17's "Re-run onboarding" is App's to perform, so the page only asks. */
  it("offers re-run onboarding only when App can perform it", async () => {
    const { unmount } = render(
      <Diagnostics config={config()} update={vi.fn(async () => true)} />,
    );
    await screen.findByText("0.1.0");
    expect(screen.queryByRole("button", { name: "Re-run onboarding" })).toBeNull();
    unmount();

    const rerun = vi.fn();
    render(
      <Diagnostics
        config={config()}
        update={vi.fn(async () => true)}
        onRerunOnboarding={rerun}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Re-run onboarding" }));
    expect(rerun).toHaveBeenCalledOnce();
  });
});

/**
 * ST-16 / PR-7 — the bundle export, which is the requirement that was broken.
 *
 * `save_diagnostics_bundle(path, report)` takes the path the user picked and
 * the report the preview showed; the button once called it with neither, so it
 * failed at runtime every time and then wrote a report nobody had read. These
 * assert the **argument shape** against a fixture of the Rust signature's keys
 * rather than a blanket mock: a mock that accepts anything would have passed
 * before the fix as happily as after it.
 */
describe("the diagnostics bundle", () => {
  /**
   * The keys `save_diagnostics_bundle` takes.
   *
   * Spelled here as a fixture so the assertion is against the signature rather
   * than against whatever the call site happens to send.
   */
  const BUNDLE_ARGS = ["path", "report"] as const;

  it("picks a path, previews the contents, and only then writes", async () => {
    render(<Diagnostics config={config()} update={vi.fn(async () => true)} />);
    fireEvent.click(await screen.findByRole("button", { name: "Save bundle…" }));

    // The preview is up and nothing has been written.
    const preview = await screen.findByLabelText("Diagnostics bundle contents");
    expect(preview.textContent).toContain("# Flux diagnostics");
    expect(wrote("pick_bundle_path").length).toBe(1);
    expect(wrote("save_diagnostics_bundle")).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Write the file" }));
    await waitFor(() => expect(wrote("save_diagnostics_bundle").length).toBe(1));
  });

  it("sends exactly the arguments the Rust command declares", async () => {
    render(<Diagnostics config={config()} update={vi.fn(async () => true)} />);
    fireEvent.click(await screen.findByRole("button", { name: "Save bundle…" }));
    await screen.findByLabelText("Diagnostics bundle contents");
    fireEvent.click(screen.getByRole("button", { name: "Write the file" }));
    await waitFor(() => expect(wrote("save_diagnostics_bundle").length).toBe(1));

    const args = wrote("save_diagnostics_bundle")[0].args as Record<string, unknown>;
    expect(Object.keys(args).sort()).toEqual([...BUNDLE_ARGS].sort());
    expect(typeof args.path).toBe("string");
    expect(args.path).toBe(BUNDLE_PATH);
    // ST-16: the bytes the preview showed are the bytes the writer is handed.
    expect(args.report).toBe(answers.copy_diagnostics);
  });

  it("writes nothing when the picker is cancelled", async () => {
    answers.pick_bundle_path = null;
    render(<Diagnostics config={config()} update={vi.fn(async () => true)} />);
    fireEvent.click(await screen.findByRole("button", { name: "Save bundle…" }));
    await act(async () => {});
    expect(screen.queryByLabelText("Diagnostics bundle contents")).toBeNull();
    expect(wrote("save_diagnostics_bundle")).toEqual([]);
  });

  /**
   * A picker that *failed* is not a picker that was cancelled — Rust now tells
   * the two apart, and the page has to say so rather than going quiet the way
   * a cancel does.
   */
  it("says so when the picker itself fails", async () => {
    rejections.pick_bundle_path = "the save dialog failed (0x80004005)";
    render(<Diagnostics config={config()} update={vi.fn(async () => true)} />);
    fireEvent.click(await screen.findByRole("button", { name: "Save bundle…" }));

    await waitFor(() => expect(notified).toHaveBeenCalled());
    expect(notified).toHaveBeenCalledWith(
      "The diagnostics bundle could not be prepared — the save dialog failed (0x80004005)",
    );
    expect(screen.queryByLabelText("Diagnostics bundle contents")).toBeNull();
  });

  /** The write is the step that touches the disk, so its refusal is named. */
  it("says so when the write fails", async () => {
    rejections.save_diagnostics_bundle = "the folder is read-only";
    render(<Diagnostics config={config()} update={vi.fn(async () => true)} />);
    fireEvent.click(await screen.findByRole("button", { name: "Save bundle…" }));
    await screen.findByLabelText("Diagnostics bundle contents");
    fireEvent.click(screen.getByRole("button", { name: "Write the file" }));

    await waitFor(() => expect(notified).toHaveBeenCalled());
    expect(notified).toHaveBeenCalledWith(
      "The diagnostics bundle could not be written — the folder is read-only",
    );
    // The preview stays up: the user's consent still stands, and retrying
    // should not mean picking the path again.
    expect(screen.getByLabelText("Diagnostics bundle contents")).toBeTruthy();
  });

  it("offers the same export on the Privacy page", async () => {
    render(<Privacy update={vi.fn(async () => true)} />);
    fireEvent.click(await screen.findByRole("button", { name: "Export diagnostics…" }));
    await screen.findByLabelText("Diagnostics bundle contents");
    fireEvent.click(screen.getByRole("button", { name: "Write the file" }));
    await waitFor(() => expect(wrote("save_diagnostics_bundle").length).toBe(1));
    expect(Object.keys(wrote("save_diagnostics_bundle")[0].args as object).sort()).toEqual(
      [...BUNDLE_ARGS].sort(),
    );
  });
});

describe("Appearance", () => {
  /** ST-14: the control writes the field. */
  it("writes high_contrast", () => {
    const update = vi.fn(async () => true);
    render(<Appearance config={config()} update={update} />);
    fireEvent.click(screen.getByRole("button", { name: /Always on/ }));
    expect(update).toHaveBeenCalledWith({ high_contrast: "always" });
  });

  /** The launcher wearing the widget theme: drawn off, writing its field. */
  it("writes launcher_follows_widgets", () => {
    const update = vi.fn(async () => true);
    render(<Appearance config={config()} update={update} />);
    const toggle = screen.getByRole("switch", { name: "Launcher matches widget theme" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    expect(update).toHaveBeenCalledWith({ launcher_follows_widgets: true });
  });

  /** ST-14: an unknown value on disk lights the fallback, not nothing. */
  it("lights auto for a value it does not know", () => {
    render(
      <Appearance config={config({ high_contrast: "sometimes" })} update={vi.fn(async () => true)} />,
    );
    expect(
      screen.getByRole("button", { name: /Follow Windows/ }).getAttribute("aria-pressed"),
    ).toBe("true");
  });

  describe("theme files", () => {
    afterEach(() => {
      delete answers.list_widget_themes;
    });

    /** The surface picker also has a Noir, so lookups stay inside this group. */
    const widgetThemes = () => within(screen.getByRole("group", { name: "Widget theme" }));

    const theme = (over: Partial<UserTheme>): UserTheme => ({
      id: "user:neon",
      name: "Neon",
      hint: "Pink glow",
      base: "carbon",
      css: ".a{}",
      format: 2,
      refused: null,
      ...over,
    });

    it("lists a refused file greyed out with its reason", async () => {
      answers.list_widget_themes = [theme({ id: "user:big", name: "Big", refused: "too-large", css: "" })];
      render(<Appearance config={config()} update={vi.fn(async () => true)} />);
      const button = (await screen.findByRole("button", { name: /^Big — Custom · big\.css — Over 256 KB/ })) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
    });

    it("says why a refused pick is not in use and lights its base", async () => {
      answers.list_widget_themes = [theme({ refused: "format-newer", css: "" })];
      render(<Appearance config={config({ widget_theme: "user:neon" })} update={vi.fn(async () => true)} />);
      expect((await screen.findByRole("status")).textContent).toBe(
        "Neon is not in use: Made for a newer Flux. Flux is painting Carbon instead.",
      );
      expect(widgetThemes().getByRole("button", { name: /^Carbon — / }).getAttribute("aria-pressed")).toBe("true");
    });

    describe("what the guards did", () => {
      afterEach(() => {
        delete answers.theme_status;
      });

      it("says safe mode is on", async () => {
        answers.theme_status = { safe_mode: true, disabled: null };
        answers.list_widget_themes = [theme({})];
        render(<Appearance config={config({ widget_theme: "user:neon" })} update={vi.fn(async () => true)} />);
        await waitFor(() =>
          expect(screen.getByRole("status").textContent).toBe(
            "Safe mode: themes are off until the launcher is next hidden.",
          ),
        );
      });

      it.each([
        ["search-hidden", "hid the search field"],
        ["slow", "kept the processor busy"],
      ] as const)("says why a theme was turned off: %s", async (reason, because) => {
        answers.list_widget_themes = [theme({ css: ".a{color:red}" })];
        answers.theme_status = {
          safe_mode: false,
          disabled: { id: "user:neon", hash: themeHash(".a{color:red}"), reason },
        };
        render(<Appearance config={config({ widget_theme: "user:neon" })} update={vi.fn(async () => true)} />);
        await waitFor(() =>
          expect(screen.getByRole("status").textContent).toBe(
            `Neon was turned off because it ${because}. Edit the file or pick another theme.`,
          ),
        );
        expect(widgetThemes().getByRole("button", { name: /^Carbon — / }).getAttribute("aria-pressed")).toBe("true");
      });

      it("warns that part of a theme could not be read, and still applies it", async () => {
        answers.list_widget_themes = [theme({ css: ".a{color:red} .b{{{ color: } .c{color:blue}" })];
        render(<Appearance config={config({ widget_theme: "user:neon" })} update={vi.fn(async () => true)} />);
        expect((await screen.findByRole("status")).textContent).toBe(
          "Part of Neon could not be read, so those rules are skipped.",
        );
        expect(widgetThemes().getByRole("button", { name: /^Neon — / }).getAttribute("aria-pressed")).toBe("true");
      });

      it("stays quiet for a theme that parses cleanly", async () => {
        answers.list_widget_themes = [theme({ css: ".a{color:red}" })];
        render(<Appearance config={config({ widget_theme: "user:neon" })} update={vi.fn(async () => true)} />);
        await screen.findByRole("button", { name: /^Neon — / });
        await new Promise((r) => setTimeout(r, 50));
        expect(screen.queryByRole("status")).toBeNull();
      });
    });

    it("says a missing pick is missing and lights Slate", async () => {
      answers.list_widget_themes = [];
      render(<Appearance config={config({ widget_theme: "user:gone" })} update={vi.fn(async () => true)} />);
      expect((await screen.findByRole("status")).textContent).toBe(
        "gone.css is no longer in the themes folder. Flux is painting Slate instead.",
      );
      expect(widgetThemes().getByRole("button", { name: /^Slate — / }).getAttribute("aria-pressed")).toBe("true");
      expect(widgetThemes().getByRole("button", { name: /^Noir — / }).getAttribute("aria-pressed")).toBe("false");
    });
  });
});

describe("the source switches", () => {
  /** ST-4 §4.2: each switch writes its own key under `sources`. */
  it("writes the source it names", () => {
    const update = vi.fn(async () => true);
    render(<Search config={config()} update={update} />);
    fireEvent.click(screen.getByRole("switch", { name: "Windows settings" }));
    expect(update).toHaveBeenCalledWith({
      sources: { apps: true, windows: true, settings: false, snippets: true, web: true },
    });
  });

  /** ST-4 §4.2: the five sources that ship each have a row. */
  it("offers a switch for every source that ships", () => {
    render(<Search config={config()} update={vi.fn(async () => true)} />);
    for (const name of ["Apps", "Open windows", "Windows settings", "Snippets", "Web fallback"]) {
      expect(screen.getByRole("switch", { name })).toBeTruthy();
    }
  });
});

describe("the clipboard page", () => {
  /** CL-9: turning capture off offers the deletion in the same action. */
  it("offers to delete everything in the same action as turning capture off", async () => {
    render(
      <Clipboard config={config({ clipboard_enabled: true })} update={vi.fn(async () => true)} />,
    );
    fireEvent.click(screen.getByRole("switch", { name: "Capture clipboard history" }));

    // Nothing has happened yet: the question is on screen.
    expect(wrote("clipboard_set_capture")).toEqual([]);
    fireEvent.click(
      screen.getByRole("checkbox", { name: /Also delete everything Flux has stored/ }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Turn off and delete" }));

    await waitFor(() => expect(wrote("clipboard_set_capture").length).toBe(1));
    expect(wrote("clipboard_set_capture")[0].args).toEqual({
      enabled: false,
      deleteExisting: true,
    });
  });

  it("leaves the history alone when the box is not ticked", async () => {
    render(
      <Clipboard config={config({ clipboard_enabled: true })} update={vi.fn(async () => true)} />,
    );
    fireEvent.click(screen.getByRole("switch", { name: "Capture clipboard history" }));
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    await waitFor(() => expect(wrote("clipboard_set_capture").length).toBe(1));
    expect(wrote("clipboard_set_capture")[0].args).toEqual({
      enabled: false,
      deleteExisting: false,
    });
  });

  /** 05, §4.4: the two class switches. */
  it("writes the store-images and store-file-lists switches", async () => {
    render(<Clipboard config={config()} update={vi.fn(async () => true)} />);
    fireEvent.click(screen.getByRole("switch", { name: "Store images" }));
    await waitFor(() => expect(wrote("clipboard_set_classes").length).toBe(1));
    expect(wrote("clipboard_set_classes")[0].args).toEqual({
      storeImages: false,
      storeFiles: undefined,
    });

    fireEvent.click(screen.getByRole("switch", { name: "Store file lists" }));
    await waitFor(() => expect(wrote("clipboard_set_classes").length).toBe(2));
    expect(wrote("clipboard_set_classes")[1].args).toEqual({
      storeImages: undefined,
      storeFiles: false,
    });
  });

  /**
   * ST-4 §4.4: the entry cap is the *setting*, editable, written through
   * `clipboard_set_retention`. It used to be seeded from the current entry
   * count and write nothing at all, which is a read-out wearing a field's
   * clothes.
   */
  it("edits the entry cap and writes it through the retention command", async () => {
    render(
      <Clipboard config={config({ clipboard_max_items: 10_000 })} update={vi.fn(async () => true)} />,
    );
    const field = screen.getByLabelText("Maximum entries") as HTMLInputElement;
    expect(field.value).toBe("10000");

    fireEvent.change(field, { target: { value: "500" } });
    fireEvent.blur(field);
    await waitFor(() => expect(wrote("clipboard_set_retention").length).toBe(1));
    expect(wrote("clipboard_set_retention")[0].args).toEqual({
      budgetBytes: undefined,
      maxAgeDays: undefined,
      clearMaxAge: undefined,
      maxItems: 500,
    });
  });

  /** ST-4 §4.4: out of range clamps rather than refusing. */
  it("clamps an out-of-range cap", async () => {
    render(<Clipboard config={config()} update={vi.fn(async () => true)} />);
    const field = screen.getByLabelText("Maximum entries") as HTMLInputElement;
    fireEvent.change(field, { target: { value: "5" } });
    fireEvent.blur(field);
    await waitFor(() => expect(wrote("clipboard_set_retention").length).toBe(1));
    expect((wrote("clipboard_set_retention")[0].args as { maxItems: number }).maxItems).toBe(100);
  });

  /**
   * Clearing the box to retype is not an answer. `Number("")` is 0, so this
   * used to commit the floor the instant focus left the field.
   */
  it("puts the value back when the field is emptied", async () => {
    render(
      <Clipboard config={config({ clipboard_max_items: 500 })} update={vi.fn(async () => true)} />,
    );
    const field = screen.getByLabelText("Maximum entries") as HTMLInputElement;
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.blur(field);
    expect(field.value).toBe("500");
    expect(wrote("clipboard_set_retention")).toEqual([]);
  });
});

describe("SN-2's trigger rules", () => {
  /** SN-2's acceptance: three failures, three distinct messages. */
  it("refuses each way with its own message", () => {
    const short = triggerProblem("a");
    const spaced = triggerProblem("a b");
    const long = triggerProblem("x".repeat(33));

    expect(short).toBeTruthy();
    expect(spaced).toBeTruthy();
    expect(long).toBeTruthy();
    expect(new Set([short, spaced, long]).size).toBe(3);
  });

  it("accepts what the rule allows, including an empty trigger", () => {
    expect(triggerProblem("")).toBeNull();
    expect(triggerProblem("sig")).toBeNull();
    expect(triggerProblem("x".repeat(32))).toBeNull();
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

  /**
   * AX-8, over the page the three new controls landed on: nothing that answers
   * a click is unreachable from the keyboard. The favourites picker is a
   * `select` and the toggle-order rows are buttons for exactly this reason —
   * a drag handle would be the one interaction that is not.
   */
  it("leaves nothing on General that only a pointer can reach", async () => {
    answers.list_audio_devices = {
      switching_available: true,
      endpoints: [
        {
          id: "{headset}",
          name: "Headset",
          adapter: "",
          direction: "render",
          default_console: false,
          default_multimedia: false,
          default_communications: false,
        },
      ],
    };
    answers.list_toggles = [
      { id: "wifi", label: "Wi-Fi", group: "radio", on: true, available: true, unavailable_reason: null },
      {
        id: "dark_mode",
        label: "Dark mode",
        group: "appearance",
        on: false,
        available: true,
        unavailable_reason: null,
      },
    ];
    const { container } = render(
      <General
        config={config({ audio_favourites: ["{headset}"] })}
        update={vi.fn(async () => true)}
        apps={[]}
      />,
    );
    await screen.findByRole("button", { name: "Move Wi-Fi down" });
    await act(async () => {});
    expect(unreachableClickables(container)).toEqual([]);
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
