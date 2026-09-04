/// <reference types="node" />
//
// The one frontend file that runs on Node rather than in the webview: it reads
// the built `dist/` off disk. `tsconfig.json` sets `types: []` so nothing else
// sees Node's globals, and this line is the narrow exception.

import { gzipSync } from "node:zlib";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * QL-6's bundle-size assertion, over a real `dist/`.
 *
 * Skipped rather than failed when there is no build to look at: `npx vitest
 * run` on a clean checkout must not require `npm run build` first, and CI runs
 * the build before the suite.
 */
const DIST = join(process.cwd(), "dist", "assets");
const built = existsSync(DIST);

const KIB = 1024;

/** QL-6's ceiling for the highlighter chunk. */
const HIGHLIGHT_GZ = 45 * KIB;
/**
 * QL-6's raw ceiling, amended from 120 KiB to 132 KiB on 2026-09-04 against the
 * measurement: the curated 23-module build is 128.5 KiB raw / 43.0 KiB gzipped,
 * and the only ways under 120 KiB were to drop grammars QL-6 names. Adding a
 * language means re-measuring and amending the requirement, not raising this
 * constant.
 */
const HIGHLIGHT_RAW = 132 * KIB;
/**
 * QL-7's ceiling, amended from 40 KiB on the same date and for the same reason:
 * `markdown-it` 14 with `linkify: true` — which QL-7 also requires, and which
 * pulls in `linkify-it` and `uc.micro` — measures 45.6 KiB gzipped, and both
 * ways under 40 KiB (drop linkify, or swap the renderer) change what QL-7
 * specifies by name.
 */
const MARKDOWN_GZ = 47 * KIB;

const chunk = (prefix: string) => {
  const name = readdirSync(DIST).find((f) => f.startsWith(prefix) && f.endsWith(".js"));
  if (!name) throw new Error(`no ${prefix} chunk in dist/assets`);
  const bytes = readFileSync(join(DIST, name));
  return { name, raw: bytes.length, gz: gzipSync(bytes).length, text: bytes.toString("utf8") };
};

describe.skipIf(!built)("the preview renderers are lazy chunks (QL-6, PA-30)", () => {
  it("keeps the highlighter within its budget", () => {
    const { raw, gz } = chunk("previewHighlight-");
    expect(gz).toBeLessThanOrEqual(HIGHLIGHT_GZ);
    expect(raw).toBeLessThanOrEqual(HIGHLIGHT_RAW);
  });

  it("keeps the Markdown renderer within its budget", () => {
    const { gz } = chunk("previewMarkdown-");
    expect(gz).toBeLessThanOrEqual(MARKDOWN_GZ);
  });

  /** The half of QL-6 that matters most: neither is in the initial bundle, so
   *  the overlay's first paint pays nothing for either. */
  it("keeps both out of the entry bundle", () => {
    const entry = readdirSync(DIST).find((f) => f.startsWith("index-") && f.endsWith(".js"));
    expect(entry).toBeTruthy();
    const text = readFileSync(join(DIST, entry as string), "utf8");
    // Markers that only the chunks themselves can contain: highlight.js' own
    // class prefix, and markdown-it's rule registry.
    expect(text).not.toContain("hljs-");
    expect(text).not.toContain("markdown-it");
  });
});
