// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import HotkeyCapture from "../HotkeyCapture";
import { RegistrationNote, ShortcutRow, reservedGuard } from "./General";
import { HOTKEY_REASON, RESERVED_CHORDS, isReservedChord } from "../../lib/commands";
import reservedFixture from "../../lib/reservedChords.json";

/** Every command the field could send, so a test can assert none was. */
const calls: string[] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string) => {
    calls.push(cmd);
    return null;
  },
}));

beforeEach(() => {
  calls.length = 0;
});
afterEach(cleanup);

/**
 * ST-3's three states, one snapshot each.
 *
 * The note is rendered on its own rather than through the whole page because
 * what the requirement is about is the sentence: a row that is bound says
 * nothing, a row the user switched off says it is off, and a row Flux could not
 * register says why it could not.
 */
describe("ST-3: the registration note", () => {
  const note = (status: Parameters<typeof RegistrationNote>[0]["status"]) => {
    render(<RegistrationNote label="launcher shortcut" status={status} />);
    return screen.getByRole("status").textContent;
  };

  it("says nothing about a shortcut that is bound", () => {
    expect(note({ state: "registered" })).toMatchInlineSnapshot(`""`);
  });

  it("says nothing while the state is still unknown", () => {
    // PA-32 holds the registration back for the app index; a note in that
    // window would accuse a shortcut that is about to work.
    expect(note(undefined)).toMatchInlineSnapshot(`""`);
  });

  it("says a shortcut the user cleared is switched off", () => {
    expect(note({ state: "unbound" })).toMatchInlineSnapshot(
      `"The launcher shortcut is switched off — no keys open it."`,
    );
  });

  it("names the app-holds-it reason when registration failed", () => {
    expect(note({ state: "taken", reason: HOTKEY_REASON.taken })).toMatchInlineSnapshot(
      `"The launcher shortcut is not registered — Another app already owns this shortcut. Flux cannot take it while that app is running."`,
    );
  });

  it("names the reserved reason when Windows keeps the combination", () => {
    expect(note({ state: "reserved", reason: HOTKEY_REASON.reserved })).toMatchInlineSnapshot(
      `"The launcher shortcut is not registered — Windows keeps this shortcut for itself. Pick another."`,
    );
  });

  it("names the malformed reason when the saved string does not parse", () => {
    expect(note({ state: "invalid", reason: HOTKEY_REASON.invalid })).toMatchInlineSnapshot(
      `"The launcher shortcut is not registered — That is not a shortcut Flux understands."`,
    );
  });

  it("ends the sentence rather than on a dash when there is no reason", () => {
    // `reason` is optional on the bridge, and the note used to append the dash
    // before reading it.
    expect(note({ state: "taken" })).toMatchInlineSnapshot(
      `"The launcher shortcut is not registered."`,
    );
  });
});

/**
 * PA-37 and WS-31, on the side that has to answer before a rebind is committed.
 * The Rust half is `is_reserved` in `src-tauri/src/hotkeys.rs`, and the two
 * lists are the same list written twice — there is no way to share it across
 * the bridge without a round trip, which is exactly what the requirement is
 * asking to happen before.
 */
describe("PA-37: the reserved list", () => {
  it("is the fixture Rust compiles in", () => {
    // `src/lib/reservedChords.json` is the one list; `hotkeys.rs` reads the
    // same file through `include_str!` and pins it with
    // `the_reserved_list_is_the_shared_fixture`.
    expect(RESERVED_CHORDS).toEqual(reservedFixture);
    expect(RESERVED_CHORDS).toContain("Ctrl+Alt+Delete");
  });

  it("refuses a reserved chord whatever order its tokens are in", () => {
    // Modifiers are told from the key by name, not by position, so a chord the
    // capture assembled key-first still matches.
    for (const chord of ["Delete+Ctrl+Alt", "Escape+Shift+Ctrl"]) {
      expect(isReservedChord(chord)).toBe(true);
    }
    expect(isReservedChord("Ctrl+Alt+Backspace")).toBe(false);
  });

  it("refuses every Windows-key chord under any spelling", () => {
    for (const chord of ["Win+Space", "Win+L", "Super+Space", "Meta+K", "Ctrl+Win+Left"]) {
      expect(isReservedChord(chord)).toBe(true);
    }
  });

  it("refuses the shell's own combinations, abbreviated or not", () => {
    for (const chord of ["Ctrl+Alt+Delete", "Ctrl+Alt+Del", "Alt+Ctrl+Del", "Ctrl+Shift+Esc"]) {
      expect(isReservedChord(chord)).toBe(true);
    }
  });

  it("lets a free chord through", () => {
    for (const chord of ["Ctrl+Space", "Alt+Space", "Ctrl+Alt+V", "Ctrl+Alt+D"]) {
      expect(isReservedChord(chord)).toBe(false);
    }
  });

  /**
   * PA-37's acceptance, the half that happens in the browser: the warning is on
   * the field before anything is committed, and the shortcut in force is left
   * exactly as it was — no command is sent at all.
   */
  it("warns on the field and sends nothing when Win+Space is pressed", async () => {
    const onCommit = vi.fn(async () => true);
    render(
      <HotkeyCapture
        label="launcher shortcut"
        hint="Opens and closes the overlay"
        hotkey="Ctrl+Space"
        guard={reservedGuard}
        onCommit={onCommit}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Change the launcher shortcut/ }));
    fireEvent.keyDown(window, { code: "Space", key: " ", metaKey: true });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(HOTKEY_REASON.reserved);
    expect(calls).toEqual([]);
    expect(onCommit).not.toHaveBeenCalled();
  });

  /** The same field still takes a chord Flux may have. */
  it("commits a free chord", async () => {
    const onCommit = vi.fn(async () => true);
    render(
      <HotkeyCapture
        label="launcher shortcut"
        hint="Opens and closes the overlay"
        hotkey="Ctrl+Space"
        guard={reservedGuard}
        onCommit={onCommit}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Change the launcher shortcut/ }));
    fireEvent.keyDown(window, { code: "Space", key: " ", altKey: true });

    await waitFor(() => expect(calls).toEqual(["set_hotkey"]));
    expect(onCommit).toHaveBeenCalledWith("Alt+Space");
  });

  /**
   * KB-3's one-click alternative goes through the same guard as the field.
   * It bypassed it, so a reserved fallback was sent to Rust to be refused,
   * and the refusal went to the console where no user sees it.
   */
  it("refuses a reserved fallback on the button and says so inline", async () => {
    const onCommit = vi.fn(async () => true);
    render(
      <ShortcutRow
        label="launcher shortcut"
        hint="Opens and closes the overlay"
        hotkey="Ctrl+Space"
        fallback="Win+Space"
        status={{ state: "taken", reason: HOTKEY_REASON.taken }}
        onCommit={onCommit}
        onSettled={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /instead/ }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(HOTKEY_REASON.reserved);
    expect(calls).toEqual([]);
    expect(onCommit).not.toHaveBeenCalled();
  });

  /** The same button still takes a fallback Flux may have. */
  it("commits a free fallback", async () => {
    const onCommit = vi.fn(async () => true);
    render(
      <ShortcutRow
        label="launcher shortcut"
        hint="Opens and closes the overlay"
        hotkey="Ctrl+Space"
        fallback="Alt+Space"
        status={{ state: "taken", reason: HOTKEY_REASON.taken }}
        onCommit={onCommit}
        onSettled={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /instead/ }));

    await waitFor(() => expect(calls).toEqual(["set_hotkey"]));
    expect(onCommit).toHaveBeenCalledWith("Alt+Space");
  });
});
