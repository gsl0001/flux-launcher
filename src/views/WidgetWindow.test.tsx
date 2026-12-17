// @vitest-environment jsdom
//
// What a press on a widget card *does*, as opposed to what the card draws.
//
// `lib/dragRegion.test.tsx` renders the cards statically and checks the markup
// obeys the rule; this one runs the effects and the handlers. The two are
// separate files because they need different things — that one wants nine cards
// and no Tauri at all, this one wants one card and a Tauri that answers.

import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { UserTheme } from "../lib/commands";

/** Shared with the module mocks below, which `vi.mock` hoists above the imports. */
const tauri = vi.hoisted(() => ({
  /** Every command that crossed the bridge, in order. */
  calls: [] as Array<{ cmd: string; args: Record<string, unknown> }>,
  /** The card's own `onMoved` handler, so a test can move the window. */
  moved: null as null | ((event: { payload: { x: number; y: number } }) => void),
  setSize: vi.fn(async () => {}),
}));

// One mock for the whole backend: every wrapper in `lib/commands` is a thin
// call through this, so intercepting it leaves the real wrappers — and their
// argument names, which a hand-written stub would be free to get wrong — in the
// path being tested.
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    tauri.calls.push({ cmd, args });
    if (cmd === "get_config") return CONFIG;
    if (cmd === "list_widget_themes") return USER_THEMES;
    return null;
  },
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    setSize: tauri.setSize,
    onMoved: async (handler: (event: { payload: { x: number; y: number } }) => void) => {
      tauri.moved = handler;
      return () => {};
    },
  }),
  currentMonitor: async () => ({
    size: { width: 1920, height: 1080 },
    position: { x: 0, y: 0 },
    scaleFactor: 1,
  }),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: async () => () => {},
}));

/** Enough of a config for the frame; the clock card asks for nothing else. */
const CONFIG = {
  widget_theme: "slate",
  widget_scale: {},
  widget_pos: {},
  pins: [],
  widget_tools: [],
  workspaces: [],
  weather_place: "",
  weather_connect: false,
  launch_columns: 5,
  launch_vertical: false,
  high_contrast: "auto",
};

/** What the themes folder holds, for the theme-file tests. */
const USER_THEMES: UserTheme[] = [
  {
    id: "user:neon",
    name: "Neon",
    hint: "",
    base: "carbon",
    css: '[data-part="time"] { color: rgb(1, 2, 3); }',
    format: 1,
    refused: null,
  },
];

/** The card the presses land on.
 *
 *  The clock, because it needs no data to draw and because opening it puts a
 *  real control on screen — the calendar's month arrows — which is what the
 *  "a press on a control is not a press on the card" rule is about. */
const CARD = "clock";

// `WidgetWindow` reads which card it is from the query string at module scope,
// so the URL is set before the import. Once, at the top of the file, rather than
// per test behind a `vi.resetModules()`: every test opens the same card, so a
// fresh module graph per test bought nothing and cost a re-evaluation of the
// whole card tree — around half a second each, which is most of what used to
// put these tests near the 5 s ceiling on a loaded machine.
window.history.replaceState({}, "", `/?view=widget&card=${CARD}`);
const { WidgetWindow } = await import("./WidgetWindow");

/**
 * Mounts the window the way its own window would, and hands back the parts a
 * press can land on.
 *
 * Everything is scoped to this render's own container rather than to the
 * document. Vitest's globals are off in this project — the suites import
 * `describe` and `it` by name — and Testing Library only registers its
 * automatic cleanup when there is a global `afterEach` to hang it on, so
 * without the `cleanup()` below every card stays in the document and a
 * document-wide query answers about the first test's card instead of this
 * one's. Scoping as well as cleaning means a leak shows up as a failure here
 * rather than as an answer from the wrong card.
 */
async function open() {
  const { container } = render(<WidgetWindow />);
  // The card mounts before its config lands. Waiting for the config means the
  // handlers under test are running against the same state they would in the
  // app, rather than against the first paint.
  await waitFor(() => expect(tauri.calls.some((c) => c.cmd === "get_config")).toBe(true));
  await waitFor(() => expect(tauri.moved).not.toBeNull());

  const at = within(container);
  const one = (selector: string) => {
    const found = container.querySelectorAll(selector);
    expect(found, `expected exactly one ${selector} on the card`).toHaveLength(1);
    return found[0];
  };
  return {
    /** Whether the card is open, asked the way the user would know: the
     *  calendar is showing. */
    isOpen: () => at.queryByLabelText("Next month") !== null,
    control: (label: string) => at.getByLabelText(label),
    grip: () => one('[title="Drag to move"]'),
    corner: () => one('[title="Drag to resize"]'),
    /** The card body — the thing a press is meant to open. */
    body: () => one("[data-widget-theme]"),
  };
}

const saved = () => tauri.calls.filter((c) => c.cmd === "set_widget_position");

beforeEach(() => {
  tauri.calls.length = 0;
  tauri.moved = null;
  tauri.setSize.mockClear();
  // jsdom has no ResizeObserver, and the card watches itself with one.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // Nor does it implement pointer capture, which the resize gesture takes so
  // the drag survives the pointer leaving the window. Both are jsdom's gaps
  // rather than the card's, so they are filled rather than worked around.
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
});

afterEach(() => {
  // Explicit, because Testing Library only installs this itself when the test
  // framework exposes a global `afterEach`, and this project runs without
  // Vitest's globals. Without it each card is left mounted and the next test
  // inherits it.
  cleanup();
  vi.unstubAllGlobals();
});

describe("opening and closing a card", () => {
  it("opens on a press, and closes on the next one", async () => {
    const user = userEvent.setup();
    const card = await open();
    expect(card.isOpen(), "a card starts closed — an open one would be a card that grew").toBe(
      false,
    );

    await user.click(card.body());
    expect(card.isOpen()).toBe(true);

    await user.click(card.body());
    expect(card.isOpen()).toBe(false);
  });

  /**
   * The reason the body's handler checks `closest("button, input")`.
   *
   * Every control on an opened card is inside the thing that closes it, so
   * without the check, using one would take the card away mid-gesture — and on
   * a card with a text field it would take the field, and what was being typed
   * into it, along with it.
   */
  it("stays open when a control inside it is used", async () => {
    const user = userEvent.setup();
    const card = await open();
    await user.click(card.body());
    expect(card.isOpen()).toBe(true);

    await user.click(card.control("Next month"));
    expect(card.isOpen(), "using the calendar closed the calendar").toBe(true);

    await user.click(card.control("Previous month"));
    expect(card.isOpen()).toBe(true);
  });

  /** Both corner marks stop the press reaching the body: picking a card up is
   *  not asking to see more of it, and neither is resizing one. */
  it("stays closed when the grip or the resize corner is pressed", async () => {
    const user = userEvent.setup();
    const card = await open();

    await user.click(card.grip());
    expect(card.isOpen(), "the grip opened the card").toBe(false);

    await user.click(card.corner());
    expect(card.isOpen(), "the resize corner opened the card").toBe(false);
  });

  it("asks for Settings on a right-click, and does not open the card", async () => {
    const card = await open();
    fireEvent.contextMenu(card.body());

    await waitFor(() =>
      expect(tauri.calls.some((c) => c.cmd === "open_widget_settings")).toBe(true),
    );
    expect(card.isOpen()).toBe(false);
  });
});

/**
 * The bug this whole line of work started from, end to end.
 *
 * A card remembers where it was dragged to. Its only evidence is `onMoved`,
 * which cannot tell a drag from the placement Rust does when it stacks the
 * column — so it watches the pointer too. Arming that on *any* press was the
 * bug: the launch strip's row stepper and orientation button both change the
 * card's width, a width that changes moves a window laid out from the right
 * edge of the screen, and pressing one therefore saved a position the user
 * never chose. The card counted as hand-placed from then on and dropped out of
 * the column for good, with nothing in the UI to undo it.
 *
 * `dragRegion.test.tsx` pins the rule and the markup. This pins the wiring: a
 * press, a move, and whether anything reached the disk.
 */
describe("remembering where a card was dragged to", () => {
  /** Moves the window the way Rust does, and gives the debounce time to fire. */
  async function moveWindow() {
    // The write is debounced to 400 ms after the card stops moving, and the
    // clock is faked rather than waited out: four tests sleeping 600 ms of wall
    // time was most of this file's runtime and all of the reason it sat near
    // the per-test ceiling.
    //
    // Faked here rather than in `beforeEach` because `open()`'s `waitFor`s need
    // a real clock — Testing Library drives a fake one only when it can find
    // the test framework's globals, and this project runs without them.
    vi.useFakeTimers();
    try {
      tauri.moved!({ payload: { x: 640, y: 480 } });
      await vi.advanceTimersByTimeAsync(600);
    } finally {
      vi.useRealTimers();
    }
  }

  it("saves the spot when the drag started on the grip", async () => {
    const card = await open();
    fireEvent.pointerDown(card.grip());
    await moveWindow();

    await waitFor(() => expect(saved()).toHaveLength(1));
    expect(saved()[0].args).toMatchObject({ card: CARD, x: 640, y: 480 });
  });

  it("saves nothing when the press was on a control", async () => {
    const user = userEvent.setup();
    const card = await open();
    await user.click(card.body());

    // A real control on a real card — and one whose press, in the app, changes
    // what the card is showing and so can move the window under it.
    fireEvent.pointerDown(card.control("Next month"));
    await moveWindow();

    expect(saved(), "pressing a control pinned the card").toHaveLength(0);
  });

  /**
   * The corner is covered twice over, and it is worth writing down which cover
   * this test is actually holding.
   *
   * `startResize` stops the press propagating, so the window's own listener
   * never sees it at all — which means this passes even with the grip rule
   * reverted to "any press counts". The rule is the second cover, and it is
   * `dragRegion.test.tsx` that pins that one. What fails here is the case where
   * a move is saved with no pointer check at all.
   */
  it("saves nothing when the press was on the resize corner", async () => {
    const card = await open();
    fireEvent.pointerDown(card.corner());
    await moveWindow();

    expect(saved(), "resizing a card pinned it where it stood").toHaveLength(0);
  });

  /** Rust places every never-moved card whenever any of them changes size. No
   *  pointer is involved, and none of those may be mistaken for the user's. */
  it("saves nothing when Rust moves the card on its own", async () => {
    await open();
    await moveWindow();

    expect(saved(), "a move nobody asked for was saved as a placement").toHaveLength(0);
  });
});

describe("a theme file", () => {
  const ORIGINAL_THEME = { ...USER_THEMES[0] };

  afterEach(() => {
    CONFIG.widget_theme = "slate";
    CONFIG.high_contrast = "auto";
    USER_THEMES[0] = { ...ORIGINAL_THEME };
  });

  it("is injected on top of its base", async () => {
    CONFIG.widget_theme = "user:neon";
    const card = await open();

    await waitFor(() => expect(card.body().getAttribute("data-widget-theme")).toBe("carbon"));
    expect(card.body().getAttribute("data-user-theme")).toBe("neon");
    expect(card.body().querySelector("style")?.textContent).toContain('[data-part="time"]');
    // The hook the stylesheet aims at is really on the card.
    expect(card.body().querySelector('[data-card="clock"] [data-part="time"]')).not.toBeNull();
  });

  it("that has been deleted falls back to the default with no stylesheet", async () => {
    CONFIG.widget_theme = "user:gone";
    const card = await open();

    await waitFor(() =>
      expect(tauri.calls.some((c) => c.cmd === "list_widget_themes")).toBe(true),
    );
    expect(card.body().getAttribute("data-widget-theme")).toBe("slate");
    expect(card.body().querySelector("style")).toBeNull();
  });

  it("is not injected when refused, and its base still paints", async () => {
    USER_THEMES[0] = { ...USER_THEMES[0], refused: "format-unreadable", css: "" };
    CONFIG.widget_theme = "user:neon";
    const card = await open();
    await waitFor(() => expect(card.body().getAttribute("data-widget-theme")).toBe("carbon"));
    expect(card.body().querySelector("style")).toBeNull();
    expect(card.body().hasAttribute("data-user-theme")).toBe(false);
  });

  it("paints Slate when the picked file is missing", async () => {
    CONFIG.widget_theme = "user:gone";
    const card = await open();
    await waitFor(() => expect(card.body().getAttribute("data-widget-theme")).toBe("slate"));
    expect(card.body().querySelector("style")).toBeNull();
  });

  describe("that shapes the card", () => {
    const shapeCalls = () => tauri.calls.filter((c) => c.cmd === "set_widget_shape");

    beforeEach(() => {
      CONFIG.widget_theme = "user:neon";
    });

    // Before the circle: a card from the circle test can still be finishing a
    // fit after it unmounts, and its call would land in this one's list.
    it("sends rect when the theme says nothing about the shape", async () => {
      const card = await open();

      await waitFor(() => expect(card.body().querySelector("style")).not.toBeNull());
      await waitFor(() => expect(shapeCalls().length).toBeGreaterThan(0));
      expect(shapeCalls().every((c) => c.args.shape === "rect")).toBe(true);
      expect(card.body().getAttribute("data-shape")).toBe("rect");
    });

    it("sends a circle and marks the wrapper when the theme asks for one", async () => {
      USER_THEMES[0] = { ...USER_THEMES[0], css: '[data-card="clock"] { --w-shape: circle; }' };
      const card = await open();

      await waitFor(() =>
        expect(shapeCalls().slice(-1)[0]?.args).toMatchObject({ shape: "circle" }),
      );
      await waitFor(() => expect(card.body().getAttribute("data-shape")).toBe("circle"));
    });
  });

  it("is not injected under high contrast 'always'", async () => {
    CONFIG.widget_theme = "user:neon";
    CONFIG.high_contrast = "always";
    const card = await open();
    await waitFor(() => expect(card.body().getAttribute("data-widget-theme")).toBe("carbon"));
    expect(card.body().querySelector("style")).toBeNull();
  });
});
