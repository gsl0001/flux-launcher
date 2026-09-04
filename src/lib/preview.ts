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

/** What the panel is pointed at. A path and the name to say while it loads. */
export interface PreviewTarget {
  path: string;
  name: string;
}

/**
 * The path a row can be previewed from, or null for a row that has none.
 *
 * The `file:` namespace is the only one that names something on disk (SI-2), so
 * it is the only one Space opens — and the path is taken off the key rather
 * than off a new field, because the key is what the source already committed to
 * and every file source writes into the same namespace.
 *
 * This is the whole of the frontend's side of the trust boundary: it never
 * composes a path, it only carries one that a source produced. `preview.rs`
 * validates whatever arrives regardless (see its module header).
 */
export function previewTargetFor(row: { key: string; name: string } | undefined): PreviewTarget | null {
  if (!row?.key.startsWith(KEY_PREFIX.file)) return null;
  const path = row.key.slice(KEY_PREFIX.file.length);
  return path ? { path, name: row.name } : null;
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
 * Empty the backend's grant-dedup ledger (PA-55).
 *
 * Called from `hide.ts`. This revokes nothing: Tauri's forbidden list is
 * permanent, so a path granted for a preview stays servable until Flux exits,
 * and pretending otherwise is what used to make a second look at the same file
 * degrade to its thumbnail. All this does is let the ledger stop growing across
 * a long session. Failures are logged rather than thrown — the caller is a
 * dismissal, with nowhere to report to.
 */
export const clearPreviewGrants = (): Promise<void> =>
  invoke<void>("clear_preview_grants").catch((e: unknown) => {
    console.error("flux: the preview grant ledger was not cleared", e);
  });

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
