/**
 * Turning a keypress into the string the global-shortcut plugin parses.
 *
 * The plugin splits on "+", takes every modifier first and exactly one main key
 * last, and matches every token case-insensitively — so "Ctrl+Alt+Space" and
 * "control+alt+SPACE" are the same shortcut. It names keys after their W3C
 * `KeyboardEvent.code` values ("Space", "F5", "ArrowUp", "Backquote"), with
 * short aliases for the two long families: "A" for "KeyA", "1" for "Digit1".
 * The aliases are what gets stored, because the config file is something a user
 * can open, and "Ctrl+Alt+KeyK" reads like a bug.
 *
 * Keys are recognised from `code` rather than `key`, so the chord is the
 * physical combination the user pressed: `key` on Ctrl+Alt+K reports whatever
 * the layout produces under those modifiers, which on some layouts is not a
 * letter at all. `key` is the fallback, for input that carries no scan code and
 * so arrives with `code` empty — remapping tools, on-screen keyboards, macro
 * pads, automation. Without it the field simply refuses everything those send,
 * which is the same failure the pinned grid's Alt+1-9 works around.
 */

/** Modifier codes, which can never be the main key of a chord. */
const MODIFIER_CODES = new Set([
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "AltGraph",
  "ShiftLeft",
  "ShiftRight",
  "MetaLeft",
  "MetaRight",
]);

/** The same keys as `key` values, for input that carries no `code`. */
const MODIFIER_KEYS = new Set(["Control", "Alt", "AltGraph", "Shift", "Meta", "OS"]);

/** Every `code` the plugin has a key for, mapped to the token it is stored as. */
const KEY_TOKENS: Record<string, string> = (() => {
  const tokens: Record<string, string> = {};

  for (let i = 0; i < 26; i += 1) {
    const letter = String.fromCharCode(65 + i);
    tokens[`Key${letter}`] = letter;
  }
  for (let i = 0; i <= 9; i += 1) tokens[`Digit${i}`] = String(i);
  for (let i = 1; i <= 24; i += 1) tokens[`F${i}`] = `F${i}`;

  for (const code of [
    "Backquote", "Backslash", "BracketLeft", "BracketRight", "Comma", "Equal",
    "Minus", "Period", "Quote", "Semicolon", "Slash",
    "Backspace", "CapsLock", "Enter", "Space", "Tab",
    "Delete", "End", "Home", "Insert", "PageDown", "PageUp",
    "ArrowDown", "ArrowLeft", "ArrowRight", "ArrowUp",
    "NumLock", "NumpadAdd", "NumpadDecimal", "NumpadDivide", "NumpadEnter",
    "NumpadEqual", "NumpadMultiply", "NumpadSubtract",
    "Numpad0", "Numpad1", "Numpad2", "Numpad3", "Numpad4",
    "Numpad5", "Numpad6", "Numpad7", "Numpad8", "Numpad9",
    "Pause", "PrintScreen", "ScrollLock",
  ]) {
    tokens[code] = code;
  }

  return tokens;
})();

/** Printable `key` values the plugin names something else. */
const KEY_PUNCTUATION: Record<string, string> = {
  "`": "Backquote",
  "\\": "Backslash",
  "[": "BracketLeft",
  "]": "BracketRight",
  ",": "Comma",
  "=": "Equal",
  "-": "Minus",
  ".": "Period",
  "'": "Quote",
  ";": "Semicolon",
  "/": "Slash",
  " ": "Space",
};

/** The token for a `key` value, when there is no `code` to go on. */
function tokenFromKey(key: string): string | undefined {
  if (/^[a-zA-Z0-9]$/.test(key)) return key.toUpperCase();
  if (key in KEY_PUNCTUATION) return KEY_PUNCTUATION[key];
  // `key` and `code` agree on the names of the non-printable keys — "Enter",
  // "ArrowUp", "F5" — so the code table answers for those directly.
  return KEY_TOKENS[key];
}

/** Just enough of a `KeyboardEvent` to read a chord off it. */
export interface Chord {
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  code: string;
  /** Only consulted when `code` is empty. */
  key?: string;
}

export type ChordResult =
  /** Nothing to decide yet — a bare modifier is the start of a chord, not one. */
  | { kind: "pending" }
  | { kind: "ok"; hotkey: string }
  | { kind: "rejected"; reason: string };

/**
 * Reads `event` as a shortcut.
 *
 * At least one modifier is required: a global shortcut with none swallows that
 * key everywhere in Windows, including inside the text field the user is typing
 * in, and nothing in Flux would give it back.
 */
export function chordFromEvent(event: Chord): ChordResult {
  const named = event.code || event.key || "";
  if (MODIFIER_CODES.has(event.code) || MODIFIER_KEYS.has(named)) {
    return { kind: "pending" };
  }

  const modifiers: string[] = [];
  if (event.ctrlKey) modifiers.push("Ctrl");
  if (event.altKey) modifiers.push("Alt");
  if (event.shiftKey) modifiers.push("Shift");
  if (event.metaKey) modifiers.push("Super");

  if (modifiers.length === 0) {
    return { kind: "rejected", reason: "Add a modifier — Ctrl, Alt, Shift or Win." };
  }

  const key = event.code ? KEY_TOKENS[event.code] : tokenFromKey(event.key ?? "");
  if (!key) {
    return {
      kind: "rejected",
      reason: named
        ? `${named} cannot be used in a shortcut.`
        : "That key cannot be used in a shortcut.",
    };
  }

  return { kind: "ok", hotkey: [...modifiers, key].join("+") };
}

/** Title-cases the tokens of a stored hotkey for display, leaving "+" between. */
export function formatHotkey(hotkey: string): string {
  return hotkey
    .split("+")
    .map((token) => token.trim())
    .filter(Boolean)
    .map((token) => token.charAt(0).toUpperCase() + token.slice(1))
    .join(" + ");
}
