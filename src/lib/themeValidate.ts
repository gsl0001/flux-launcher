import { ident, string, tokenTypes, tokenize, url } from "css-tree";

import type { ThemeRefusal, UserTheme } from "./commands";
import { resolveThemeBase } from "./widgetTheme";

/**
 * The builder's copy of the verdict Flux's `themes.rs` gives a theme file.
 *
 * The two must agree case for case on `src/lib/__fixtures__/theme-import`, so
 * the rules are written the same way: size, UTF-8, the header, then every URL in
 * document order. The URL scan walks css-tree's tokens rather than its syntax
 * tree because the tree falls back to raw text for a value it cannot parse
 * (`u\72l(…)`), which is exactly what a hostile file would use.
 */

/** Must match `MAX_BYTES` in `themes.rs`. */
const MAX_BYTES = 256 * 1024;

/** Must match `FORMAT_MAX` in `themes.rs`. */
const FORMAT_MAX = 2;

const U32_MAX = 4294967295;

// css-tree ships these at runtime but its typings omit them.
declare module "css-tree" {
  export function tokenize(source: string, onToken: (type: number, start: number, end: number) => void): void;
  export const tokenTypes: Record<
    | "WhiteSpace"
    | "Comment"
    | "Url"
    | "BadUrl"
    | "String"
    | "AtKeyword"
    | "Function"
    | "LeftParenthesis"
    | "RightParenthesis"
    | "LeftSquareBracket"
    | "RightSquareBracket"
    | "LeftCurlyBracket"
    | "RightCurlyBracket"
    | "Semicolon",
    number
  >;
}

/** Rust's `char::is_whitespace`, which is not the same set as `String.trim`. */
const RUST_WHITESPACE = "\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const LEADING = new RegExp(`^[${RUST_WHITESPACE}]+`);
const TRAILING = new RegExp(`[${RUST_WHITESPACE}]+$`);
const rustTrim = (s: string) => s.replace(LEADING, "").replace(TRAILING, "");

const asciiLower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

function parseFormat(value: string): { format: number } | { refused: ThemeRefusal } {
  if (!/^[0-9]+$/.test(value)) return { refused: "format-unreadable" };
  const n = Number(value);
  if (n === 0) return { refused: "format-unreadable" };
  if (n > U32_MAX || n > FORMAT_MAX) return { refused: "format-newer" };
  return { format: n };
}

/** Must match `HEAD_BYTES` in `themes.rs`: enough of an oversized file to read its header. */
const HEAD_BYTES = 4096;

/** A refused file still takes its name and base from its header, read
 *  leniently, as `refused` does in `themes.rs`. */
function refusedTheme(stem: string, head: Uint8Array, reason: ThemeRefusal): UserTheme {
  const header = parseText(stem, new TextDecoder("utf-8", { ignoreBOM: true }).decode(head));
  return { ...header, css: "", refused: reason };
}

interface Scope {
  fontFace: boolean;
  stringsAreUrls: boolean;
}

interface Frame {
  closer: number | null;
  scope: Scope;
  fontFaceNext: boolean;
}

function checkUrl(value: string, scope: Scope): ThemeRefusal | null {
  if (scope.fontFace) return "font-face-url";
  return asciiLower(rustTrim(value)).startsWith("data:image/") ? null : "url-not-image-data";
}

/**
 * The unquoted argument of a `url(` that css-tree tokenised as a function
 * because its name was escaped (`u\72l(`), which the CSS spec reads as a URL
 * all the same. Returns where it ends and what it holds; `value` is null when
 * the argument is malformed (a bad URL), and `end` is null when it opens with a
 * quote, which the ordinary function handling covers.
 */
function unquotedUrlAt(css: string, from: number): { end: number; value: string | null } | null {
  let i = from;
  while (i < css.length && /[ \t\r\n\f]/.test(css[i])) i++;
  if (css[i] === '"' || css[i] === "'") return null;
  const bodyStart = i;
  let bad = false;
  let sawSpace = false;
  for (; i < css.length && css[i] !== ")"; i++) {
    const c = css[i];
    if (c === "\\") {
      if (sawSpace) bad = true;
      i++;
    } else if (/[ \t\r\n\f]/.test(c)) sawSpace = true;
    else if (sawSpace || c === '"' || c === "'" || c === "(") bad = true;
  }
  const body = css.slice(bodyStart, i);
  return { end: Math.min(i + 1, css.length), value: bad ? null : url.decode(`url(${body})`) };
}

/** The first reason the stylesheet's URLs make it unusable, or null. */
function scanUrls(css: string): ThemeRefusal | null {
  const t = tokenTypes;
  const stack: Frame[] = [{ closer: null, scope: { fontFace: false, stringsAreUrls: false }, fontFaceNext: false }];
  let found: ThemeRefusal | null = null;
  let skipUntil = 0;

  tokenize(css, (type, start, end) => {
    if (found || start < skipUntil) return;
    const top = stack[stack.length - 1];
    const raw = css.slice(start, end);
    switch (type) {
      case t.Url:
        found = checkUrl(url.decode(raw), top.scope);
        break;
      case t.BadUrl:
        found = top.scope.fontFace ? "font-face-url" : "url-not-image-data";
        break;
      case t.String:
        if (top.scope.stringsAreUrls) found = checkUrl(string.decode(raw), top.scope);
        break;
      case t.AtKeyword: {
        const name = asciiLower(ident.decode(raw.slice(1)));
        if (name === "import") found = "import";
        top.fontFaceNext = name === "font-face";
        break;
      }
      case t.Function: {
        const name = asciiLower(ident.decode(raw.slice(0, -1)));
        if (name === "url" && raw.toLowerCase() !== "url(") {
          const inner = unquotedUrlAt(css, end);
          if (inner) {
            skipUntil = inner.end;
            found = checkUrl(inner.value ?? "", top.scope);
            break;
          }
        }
        const stringsAreUrls = name === "url" || name === "src" || name === "image-set" || name === "-webkit-image-set";
        stack.push({ closer: t.RightParenthesis, scope: { ...top.scope, stringsAreUrls }, fontFaceNext: false });
        break;
      }
      case t.LeftParenthesis:
        stack.push({ closer: t.RightParenthesis, scope: top.scope, fontFaceNext: false });
        break;
      case t.LeftSquareBracket:
        stack.push({ closer: t.RightSquareBracket, scope: top.scope, fontFaceNext: false });
        break;
      case t.LeftCurlyBracket:
        stack.push({
          closer: t.RightCurlyBracket,
          scope: { ...top.scope, fontFace: top.scope.fontFace || top.fontFaceNext },
          fontFaceNext: false,
        });
        top.fontFaceNext = false;
        break;
      case t.Semicolon:
        top.fontFaceNext = false;
        break;
      case t.RightParenthesis:
      case t.RightSquareBracket:
      case t.RightCurlyBracket:
        if (stack.length > 1 && top.closer === type) stack.pop();
        break;
    }
  });
  return found;
}

/**
 * What Flux would make of a theme file with this name and these bytes. `stem`
 * is the file name without `.css`.
 */
export function validateTheme(stem: string, bytes: Uint8Array): UserTheme {
  if (bytes.length > MAX_BYTES) return refusedTheme(stem, bytes.subarray(0, HEAD_BYTES), "too-large");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return refusedTheme(stem, bytes, "not-utf8");
  }
  return parseText(stem, text);
}

/** `parse` in `themes.rs`: the header, then the URL scan. */
function parseText(stem: string, text: string): UserTheme {
  // Notepad and PowerShell 5 save a BOM; it would hide the header.
  const css = text.startsWith("﻿") ? text.slice(1) : text;
  const theme: UserTheme = {
    id: `user:${stem}`,
    name: stem,
    hint: "Your theme",
    base: "slate",
    css,
    format: 1,
    refused: null,
  };

  const head = css.replace(LEADING, "");
  if (head.startsWith("/*")) {
    const rest = head.slice(2);
    const close = rest.indexOf("*/");
    const body = close === -1 ? rest : rest.slice(0, close);
    for (const rawLine of body.split("\n")) {
      const line = rustTrim(rawLine.replace(/\r$/, "")).replace(/^\*+/, "");
      const colon = line.indexOf(":");
      if (colon === -1) continue;
      const key = asciiLower(rustTrim(line.slice(0, colon)));
      const value = rustTrim(line.slice(colon + 1));
      if (key === "name" && value) theme.name = value;
      else if (key === "hint") theme.hint = value;
      else if (key === "base" && value) theme.base = resolveThemeBase(asciiLower(value));
      else if (key === "format" && value) {
        const parsed = parseFormat(value);
        if ("format" in parsed) theme.format = parsed.format;
        else theme.refused = parsed.refused;
      }
    }
  }

  if (!theme.refused) theme.refused = scanUrls(css);
  if (theme.refused) theme.css = "";
  return theme;
}
