import { invoke } from "@tauri-apps/api/core";

import { KEY_PREFIX } from "./kinds";

// The `Preview` shape mirrors `src-tauri/src/preview.rs` exactly — plain serde
// serialisations with no rename, so snake_case crosses the bridge as-is, the
// same contract every other command in `commands.ts` keeps.

/** Metadata every variant carries (QL-10, and QL-14's spoken summary). */
export interface FileMeta {
  path: string;
  name: string;
  /** Lower-case, no dot. Empty for an extensionless file. */
  extension: string;
  size_bytes: number;
  created_ms: number | null;
  modified_ms: number | null;
  accessed_ms: number | null;
  read_only: boolean;
  hidden: boolean;
  system: boolean;
  is_dir: boolean;
  /** The shell's 96 px icon as a PNG data URL (QL-10), on the card's previews. */
  icon_data_url: string | null;
  /** An `.exe`/`.dll`'s version resource, when it has one (QL-10). */
  product_name: string | null;
  product_version: string | null;
}

/** One child of a previewed folder (QL-9). */
export interface FolderEntry {
  name: string;
  is_dir: boolean;
  /** Null for a directory: QL-9 refuses to walk a tree for a preview. */
  size_bytes: number | null;
  modified_ms: number | null;
}

/** The renderable half, tagged by `type` so the switch is exhaustive. */
export type PreviewBody =
  | {
      type: "text";
      body: string;
      tail: string | null;
      truncated_head: boolean;
      truncated_tail: boolean;
      omitted_bytes: number;
      total_bytes: number;
      language_hint: string | null;
    }
  | {
      type: "markdown";
      body: string;
      tail: string | null;
      truncated_head: boolean;
      truncated_tail: boolean;
      omitted_bytes: number;
      total_bytes: number;
    }
  | { type: "image"; url: string }
  | { type: "pdf"; url: string; thumbnail_data_url: string | null }
  | { type: "media"; url: string; kind: "video" | "audio" }
  | { type: "folder"; entries: FolderEntry[]; total: number }
  | { type: "thumbnail"; png_data_url: string }
  | { type: "unavailable"; reason: string };

export interface Preview {
  meta: FileMeta;
  body: PreviewBody;
}

/**
 * What the panel is pointed at.
 *
 * `path` is the panel's identity as much as its address — it is what keys a
 * pane and what decides "the selection moved somewhere new" — so a clipboard
 * target carries its whole `clip:<id>` key there and names the payload in
 * `clipId`. Nothing reads `path` as a filename unless `clipId` is absent.
 */
export interface PreviewTarget {
  path: string;
  name: string;
  /** CL-17: the clipboard item to preview, instead of a file on disk. */
  clipId?: string;
  /** The stored thumbnail, for an image clip whose full blob was not kept. */
  clipThumb?: string | null;
}

/**
 * What a row can be previewed from, or null for a row that has none.
 *
 * Two namespaces reach Quick Look. `file:` names something on disk (SI-2) and
 * the path is taken off the key rather than off a new field, because the key is
 * what the source already committed to and every file source writes into the
 * same namespace. `clip:` names a payload the clipboard store holds (CL-17),
 * which is read through `clipboard_preview` — the store's own read, at the size
 * of a pane — rather than through a second path into the blob store.
 *
 * This is the whole of the frontend's side of the trust boundary: it never
 * composes a path, it only carries one that a source produced. `preview.rs`
 * validates whatever arrives regardless (see its module header).
 */
export function previewTargetFor(
  row: { key: string; name: string; clip?: { thumb?: string | null } } | undefined,
): PreviewTarget | null {
  if (!row) return null;
  if (row.key.startsWith(KEY_PREFIX.clip)) {
    const clipId = row.key.slice(KEY_PREFIX.clip.length);
    return clipId
      ? { path: row.key, name: row.name, clipId, clipThumb: row.clip?.thumb ?? null }
      : null;
  }
  if (!row.key.startsWith(KEY_PREFIX.file)) return null;
  const path = row.key.slice(KEY_PREFIX.file.length);
  return path ? { path, name: row.name } : null;
}

/**
 * §4's renderers, as they apply to a clipboard payload rather than a file
 * (CL-17).
 *
 * Four classes, and the order is what a clip actually carries rather than what
 * it is called: an item copied out of Explorer has both file paths and text,
 * and the paths are the thing; an item copied out of Word has text, rich text
 * and a bitmap, and the text is the thing. A pure image is the only case with
 * no text to fall back on.
 *
 * A link is not a separate class on the clipboard — it is text that is one URL
 * — and it is split out here because §4 gives it its own renderer: the URL and
 * a way to open it, with nothing fetched.
 */
export type ClipPreviewBody =
  | { type: "text"; text: string }
  | { type: "link"; url: string }
  | { type: "image"; url: string }
  | { type: "files"; files: string[] }
  | { type: "unavailable"; reason: string };

/** A single `http(s)` URL and nothing else — the link renderer's condition. */
function soleUrl(text: string): string | null {
  const trimmed = text.trim();
  if (/\s/u.test(trimmed) || !/^https?:\/\/\S+$/iu.test(trimmed)) return null;
  try {
    return new URL(trimmed).href;
  } catch {
    return null;
  }
}

export function clipPreviewBody(
  content: {
    text: string | null;
    files: string[] | null;
    image: string | null;
    image_too_large?: boolean;
    unavailable: boolean;
  },
  thumbnail?: string | null,
): ClipPreviewBody {
  if (content.unavailable) {
    return { type: "unavailable", reason: "content unavailable" };
  }
  if (content.files && content.files.length > 0) {
    return { type: "files", files: content.files };
  }
  if (content.text) {
    const url = soleUrl(content.text);
    return url ? { type: "link", url } : { type: "text", text: content.text };
  }
  // CL-11: past the 64 MiB cap only the thumbnail was kept, and it is still a
  // truer preview than a refusal. The row's own thumbnail is the fallback for a
  // preview fetch that could not carry one.
  const image = content.image ?? thumbnail ?? null;
  if (image) return { type: "image", url: image };
  // An image the preview read would not send, with no thumbnail to stand in for
  // it: PS-16 wants the pane to say which it is rather than paint nothing.
  if (content.image_too_large) {
    return { type: "unavailable", reason: "too large to preview" };
  }
  return { type: "unavailable", reason: "content unavailable" };
}

/**
 * KB-9 — the space bar rule. Space previews only when it cannot be part of the
 * query.
 *
 * Concretely (05, KB-9): the caret is at the end of the query, *and* the query
 * is empty, or already ends in a space, or matches the highlighted row's name
 * exactly. In every other position Space types a space.
 *
 * `always` is `quicklook_space_always` (QL-1), which removes the condition for
 * users who never type multi-word queries. It still requires a previewable row
 * — Space with nothing to preview has to type a space or it does nothing at all.
 */
export function spacePreviews({
  query,
  caret,
  rowName,
  always = false,
}: {
  query: string;
  /** `selectionStart`; a range selection is never the end-of-query case. */
  caret: number | null;
  /** The highlighted row's display name, or null when nothing is highlighted. */
  rowName: string | null;
  always?: boolean;
}): boolean {
  if (rowName === null) return false;
  if (always) return true;
  if (caret !== query.length) return false;
  if (query === "") return true;
  if (query.endsWith(" ")) return true;
  // "Matches exactly" is the user having typed the row's name — case-folded,
  // because nobody types `Visual Studio Code` with its capitals to reach it.
  return query.toLowerCase() === rowName.toLowerCase();
}

/**
 * Quick Look's one command (QL-1).
 *
 * `generation` is the selection this read belongs to (QL-3). The backend keeps
 * the newest it has been asked for and abandons any read a later one overtakes,
 * answering `null` — so twenty arrow presses cost one completed read rather than
 * twenty, and the panel drops a `null` the way it already drops a late answer.
 *
 * Rejects on a path the backend refuses, which is a bug in the caller.
 */
export const previewFile = (path: string, generation: number): Promise<Preview | null> =>
  invoke<Preview | null>("preview_file", { path, generation });

/**
 * The most a preview slice is highlighted before it is shown as plain text
 * (QL-6, QL-11).
 *
 * QL-11's head is a whole MiB, and highlighting a MiB is a single synchronous
 * pass that the panel has no way to interrupt — it lands on the same thread the
 * arrow keys are being pressed on. Past this the slice renders unhighlighted,
 * which is what the panel already shows for the moment before the chunk lands.
 */
export const HIGHLIGHT_CAP = 64 * 1024;

/**
 * A Markdown link's `href`, as an absolute URL the system opener may be given,
 * or `null` for one it may not (QL-7, QL-15).
 *
 * The opener hands its argument to the shell, so a preview-derived string must
 * never reach it unfiltered: `[docs](C:/Windows/System32/calc.exe)` and
 * `[docs](//10.0.0.5/share/payload.exe)` are both a click away from running a
 * program the user never chose. Only the three schemes a document legitimately
 * links out with are admitted, and a relative reference resolves against an
 * opaque base so it fails to parse rather than resolving against the overlay.
 */
export function externalHref(href: string): string | null {
  try {
    const url = new URL(href, "about:blank");
    return ["http:", "https:", "mailto:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

/** Bytes, in both the human form and the exact count QL-10 asks for. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/** The date line on the metadata card. Null stays blank rather than "Invalid". */
export function formatDate(ms: number | null): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * The one-line summary a screen reader announces when a preview opens or the
 * selection moves under it (QL-14): "PNG image, 2.3 MB, modified 2 September".
 */
export function summarise(preview: Preview): string {
  const { meta, body } = preview;
  const kind =
    body.type === "folder"
      ? `folder, ${body.total} item${body.total === 1 ? "" : "s"}`
      : meta.extension
        ? `${meta.extension.toUpperCase()} file`
        : "file";
  const size = meta.is_dir ? null : formatBytes(meta.size_bytes);
  const parts = [meta.name, kind, size, `modified ${formatDate(meta.modified_ms)}`];
  if (body.type === "unavailable") parts.push(body.reason);
  return parts.filter(Boolean).join(", ");
}
