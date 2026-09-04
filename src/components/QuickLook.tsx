import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type RefObject,
} from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";

import { clipboardPreview, openPath, type ClipPreview } from "../lib/commands";
import { useMotion } from "../lib/MotionProvider";
import {
  clipPreviewBody,
  externalHref,
  formatBytes,
  formatDate,
  previewFile,
  summarise,
  HIGHLIGHT_CAP,
  type Preview,
  type PreviewTarget,
} from "../lib/preview";
import { loadRenderers, type Renderers } from "../lib/previewRender";

/** How the preview scrolls without taking focus (KB-7). */
export type PreviewScroll = "up" | "down" | "start" | "end";

/** After this long with nothing painted, the skeleton appears (QL-12). */
export const SKELETON_MS = 120;
/** The selection can move faster than a read completes, so the read follows it
 *  late rather than per keystroke (QL-3, QL-12's 150 ms move budget). */
export const FOLLOW_MS = 60;
/** WebView2's PDF viewer has this long to fire `load` before the fallback
 *  renderer takes over (QL-5). */
export const PDF_LOAD_MS = 1500;

/**
 * QL-3's generation counter, and it is module-scope on purpose.
 *
 * The backend cancels a read the moment a *newer* generation is asked for, so
 * the number has to rise across every pane and every remount — a per-pane
 * counter would restart at 1 on each new file and no read would ever look
 * superseded. Each pane keeps its own copy of the last one it started, which is
 * what makes a late answer for a file the selection has left droppable.
 */
let lastGeneration = 0;

interface QuickLookProps {
  /**
   * What to preview. An array, not a single target, and that is deliberate:
   * multi-select preview is a v1 non-goal (QL-13) because the result list is
   * single-select, so this is always length 0 or 1 today. When section 02 adds
   * multi-select, the panel grows the n-up grid QL-13 designs — 2×2 up to 4×4,
   * each cell this same `Pane`, `Enter` opening all — and the only change here
   * is the grid class below. Nothing else in the panel assumes one target.
   */
  targets: PreviewTarget[];
  /** Set by the panel so the search bar can scroll it without taking focus. */
  scrollRef?: RefObject<((cmd: PreviewScroll) => void) | null>;
  /** Test seam: the command, so a render test needs no Tauri bridge. */
  load?: (path: string, generation: number) => Promise<Preview | null>;
  /** CL-17's other fetch: one clipboard item at preview size. Test seam for the
   *  same reason `load` is. */
  loadClip?: (id: string) => Promise<ClipPreview>;
}

/**
 * Quick Look — the side panel (PS-14, QL-1…QL-15).
 *
 * It never takes focus. Focus stays in the search field so arrows and typing
 * keep addressing the result list (PS-15, QL-14), which is why there is not a
 * single `tabIndex` or `autoFocus` in this file and why the panel is
 * `aria-modal="false"`: the list behind it is still live.
 */
export function QuickLook({
  targets,
  scrollRef,
  load = previewFile,
  loadClip = clipboardPreview,
}: QuickLookProps) {
  const { dropdown } = useMotion();
  const reducedMotion = useReducedMotion();
  const open = targets.length > 0;
  // QL-14: the dialog is labelled by the file name and *described* by the
  // visually-hidden summary each pane keeps, which is the line a screen reader
  // reads out when the preview opens and again as the selection moves.
  const summaryId = useId();

  return (
    <AnimatePresence>
      {open && (
        // A `<div>` rather than an `<aside>`: `role="dialog"` is what QL-14
        // requires, and `dialog` is not one of the roles `aside` may take — the
        // axe pass in `QuickLook.test.tsx` is what says so.
        <motion.div
          // Cross-fade, and at zero duration under reduced motion (AX-5): the
          // panel appears beside a list the user is still driving, so it must
          // not travel across what they are reading.
          initial={reducedMotion ? false : dropdown.initial}
          animate={dropdown.animate}
          exit={reducedMotion ? { opacity: 1 } : dropdown.exit}
          transition={reducedMotion ? { duration: 0 } : dropdown.transition}
          data-flux-surface=""
          data-flux-quicklook=""
          role="dialog"
          aria-modal="false"
          aria-label={`Preview of ${targets.map((t) => t.name).join(", ")}`}
          aria-describedby={targets.map((_, i) => `${summaryId}-${i}`).join(" ")}
          className={`flex min-h-0 flex-1 flex-col gap-2 overflow-hidden rounded-2xl border p-3 ${
            targets.length > 1 ? "grid grid-cols-2" : ""
          }`}
          style={{
            background: "var(--panel-bg)",
            borderColor: "var(--panel-border)",
            backdropFilter: "blur(var(--panel-blur))",
          }}
        >
          {/* The key is what resets a pane: a new target is a new mount, so
              nothing inside has to unwind the last file's state. */}
          {targets.map((target, i) =>
            target.clipId ? (
              <ClipPane
                key={target.path}
                target={target}
                summaryId={`${summaryId}-${i}`}
                scrollRef={scrollRef}
                load={loadClip}
              />
            ) : (
              <Pane
                key={target.path}
                target={target}
                summaryId={`${summaryId}-${i}`}
                scrollRef={scrollRef}
                load={load}
              />
            ),
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** One previewed file. The unit the n-up grid would repeat (QL-13). */
function Pane({
  target,
  summaryId,
  scrollRef,
  load,
}: {
  target: PreviewTarget;
  /** The id the dialog's `aria-describedby` points at (QL-14). */
  summaryId: string;
  scrollRef?: RefObject<((cmd: PreviewScroll) => void) | null>;
  load: (path: string, generation: number) => Promise<Preview | null>;
}) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [skeleton, setSkeleton] = useState(false);
  const [renderers, setRenderers] = useState<Renderers | null>(null);
  /** QL-7: `R` toggles the Markdown source. Reset per file, not per session. */
  const [raw, setRaw] = useState(false);
  const body = useRef<HTMLDivElement>(null);

  // QL-3: every move starts a new read and abandons the one before it. The
  // frontend's half is this generation counter — a late answer for a file the
  // selection has already left is dropped before it touches state, the same
  // rule `resultList.receive` applies to a superseded search epoch.
  const generation = useRef(0);
  useEffect(() => {
    const mine = (generation.current = ++lastGeneration);
    setPreview(null);
    setFailed(null);
    setRaw(false);
    const skeletonTimer = setTimeout(() => {
      if (generation.current === mine) setSkeleton(true);
    }, SKELETON_MS);

    load(target.path, mine)
      .then((next) => {
        if (generation.current !== mine) return;
        // `null` is the backend having abandoned the read because a newer
        // generation overtook it (QL-3). There is nothing to paint and nothing
        // to report: the newer read is already in flight.
        if (next === null) return;
        setPreview(next);
        setSkeleton(false);
      })
      .catch((e: unknown) => {
        if (generation.current !== mine) return;
        // A refusal from the backend is a bug in the caller, not something the
        // user did — but a blank panel is what PS-16 forbids, so it is named.
        console.error("flux: preview failed", target.path, e);
        setFailed("Flux could not preview this file.");
        setSkeleton(false);
      });

    return () => clearTimeout(skeletonTimer);
    // Not keyed on the path: the pane is, so a new file is a new mount.
  }, [load]);

  // The chunks, only for the two renderers that need them (QL-6, QL-7). A code
  // preview loads the highlighter alone; Markdown loads both, because its raw
  // toggle renders the source through the highlighter's code path.
  const needsChunk =
    preview?.body.type === "text" || preview?.body.type === "markdown" ? preview.body.type : null;
  useEffect(() => {
    if (!needsChunk || renderers) return;
    let live = true;
    loadRenderers(needsChunk === "markdown")
      .then((mod) => live && setRenderers(mod))
      .catch((e: unknown) => console.error("flux: highlighter failed to load", e));
    return () => {
      live = false;
    };
  }, [needsChunk, renderers]);

  // KB-7's `Ctrl+↑/↓` and `Ctrl+Home/End`, driven from the search field so the
  // panel scrolls without ever holding focus.
  const scroll = useCallback((cmd: PreviewScroll) => {
    const node = body.current;
    if (!node) return;
    const page = node.clientHeight * 0.9;
    if (cmd === "up") node.scrollBy({ top: -page });
    else if (cmd === "down") node.scrollBy({ top: page });
    else if (cmd === "start") node.scrollTo({ top: 0 });
    else node.scrollTo({ top: node.scrollHeight });
  }, []);
  useEffect(() => {
    if (!scrollRef) return;
    scrollRef.current = scroll;
    return () => {
      scrollRef.current = null;
    };
  }, [scroll, scrollRef]);

  const summary = preview ? summarise(preview) : `Loading preview of ${target.name}`;

  return (
    <div className="flex min-h-0 w-full flex-col gap-2">
      {/* The title block: what the preview is of, and the line QL-14 has the
          screen reader announce. */}
      <header className="min-w-0">
        <p
          style={{ fontSize: "var(--text-body)" }}
          className="flux-title truncate text-[var(--text-primary)]"
        >
          {target.name}
        </p>
        <p
          style={{ fontSize: "var(--text-label)" }}
          className="truncate font-mono text-[var(--text-tertiary)]"
        >
          {preview
            ? [
                preview.meta.is_dir ? "Folder" : preview.meta.extension.toUpperCase() || "File",
                preview.meta.is_dir ? null : formatBytes(preview.meta.size_bytes),
                formatDate(preview.meta.modified_ms),
              ]
                .filter(Boolean)
                .join(" · ")
            : target.path}
        </p>
      </header>

      {/* The live region (QL-14, AX-3). Present in the DOM before it has
          anything to say, and polite: the announcement follows the selection
          rather than interrupting what the list just said. */}
      <p id={summaryId} aria-live="polite" className="sr-only" data-flux-quicklook-summary="">
        {summary}
      </p>

      <div
        ref={body}
        // `overflow-auto` on the body alone: the results list beside it scrolls
        // independently (PS-14), and the header above stays put while a long
        // file moves under it.
        className="min-h-0 flex-1 overflow-auto rounded-xl"
        style={{ background: "var(--popover)" }}
      >
        {failed ? (
          <Refusal reason={failed} />
        ) : preview ? (
          <Body preview={preview} renderers={renderers} raw={raw} onRaw={setRaw} />
        ) : skeleton ? (
          // QL-12: a skeleton rather than a blank pane, and it carries the file
          // name so the user knows what is loading.
          <div className="flex h-full flex-col gap-2 p-3">
            <span
              style={{ fontSize: "var(--text-label)" }}
              className="text-[var(--text-tertiary)]"
            >
              Loading {target.name}…
            </span>
            <div className="h-3 w-2/3 rounded bg-white/6" />
            <div className="h-3 w-1/2 rounded bg-white/6" />
            <div className="h-3 w-3/4 rounded bg-white/6" />
          </div>
        ) : null}
      </div>

      {/* The wireframe's footer strip (05 §2, (e)). `aria-hidden`: every verb
          here is already in the keyboard model the list announces. */}
      <p
        aria-hidden="true"
        style={{ fontSize: "var(--text-label)" }}
        className="flex shrink-0 gap-4 text-[var(--text-tertiary)]"
      >
        <span>
          <kbd className="font-mono text-[var(--text-secondary)]">␣</kbd> close
        </span>
        <span>
          <kbd className="font-mono text-[var(--text-secondary)]">↵</kbd> open
        </span>
        {preview?.body.type === "markdown" &&
          preview.body.body.length <= HIGHLIGHT_CAP && (
            <span>
              <kbd className="font-mono text-[var(--text-secondary)]">R</kbd>{" "}
              {raw ? "rendered" : "raw"}
            </span>
          )}
      </p>
    </div>
  );
}

/**
 * One previewed clipboard item (CL-17, §4's renderers on a payload).
 *
 * Its own component rather than a branch inside `Pane`, because everything
 * `Pane` is built around is a file: the two lazily-loaded renderer chunks and
 * the `FileMeta` header. A clip has neither — the payload is already in the
 * store, decrypted. What the two share is the chrome, which is small, and the
 * file renderer's list, which is imported rather than copied.
 *
 * What it does share is QL-3's shape: the fetch follows the selection settling
 * rather than firing per row, and an answer for a clip the selection has left
 * is dropped before it touches state. `clipboard_preview` rather than the
 * paste path's `clipboard_get`, which hands back the whole payload — up to
 * 8 MiB of text and a 64 MiB image, once per row the arrow keys pass through.
 */
function ClipPane({
  target,
  summaryId,
  scrollRef,
  load,
}: {
  target: PreviewTarget;
  summaryId: string;
  scrollRef?: RefObject<((cmd: PreviewScroll) => void) | null>;
  load: (id: string) => Promise<ClipPreview>;
}) {
  const [content, setContent] = useState<ClipPreview | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const clipId = target.clipId ?? "";

  /** Which read this pane is waiting on. A store read is not cancellable, so
   *  this is the whole of the abandonment: a late answer is dropped. */
  const generation = useRef(0);
  useEffect(() => {
    const mine = ++generation.current;
    setContent(null);
    setFailed(null);
    const timer = setTimeout(() => {
      load(clipId).then(
        (next) => {
          if (generation.current === mine) setContent(next);
        },
        (e: unknown) => {
          if (generation.current !== mine) return;
          console.error("flux: clipboard preview failed", clipId, e);
          setFailed("Flux could not read this clipboard item.");
        },
      );
    }, FOLLOW_MS);
    return () => clearTimeout(timer);
  }, [clipId, load]);

  const scroll = useCallback((cmd: PreviewScroll) => {
    const node = body.current;
    if (!node) return;
    const page = node.clientHeight * 0.9;
    if (cmd === "up") node.scrollBy({ top: -page });
    else if (cmd === "down") node.scrollBy({ top: page });
    else if (cmd === "start") node.scrollTo({ top: 0 });
    else node.scrollTo({ top: node.scrollHeight });
  }, []);
  useEffect(() => {
    if (!scrollRef) return;
    scrollRef.current = scroll;
    return () => {
      scrollRef.current = null;
    };
  }, [scroll, scrollRef]);

  const rendered = content ? clipPreviewBody(content, target.clipThumb) : null;

  return (
    <div className="flex min-h-0 w-full flex-col gap-2" data-flux-quicklook-clip="">
      <header className="min-w-0">
        <p
          style={{ fontSize: "var(--text-body)" }}
          className="flux-title truncate text-[var(--text-primary)]"
        >
          {target.name}
        </p>
        <p
          style={{ fontSize: "var(--text-label)" }}
          className="truncate font-mono text-[var(--text-tertiary)]"
        >
          {rendered ? CLIP_BODY_LABEL[rendered.type] : "Clipboard item"}
        </p>
      </header>

      <p id={summaryId} aria-live="polite" className="sr-only" data-flux-quicklook-summary="">
        {rendered
          ? `${CLIP_BODY_LABEL[rendered.type]}, copied. ${target.name}`
          : `Loading preview of ${target.name}`}
      </p>

      <div
        ref={body}
        className="min-h-0 flex-1 overflow-auto rounded-xl"
        style={{ background: "var(--popover)" }}
      >
        {failed ? (
          <Refusal reason={failed} />
        ) : rendered ? (
          <ClipBody body={rendered} name={target.name} />
        ) : null}
      </div>

      {content?.text_truncated && (
        // The preview is capped and the payload is not, so the pane says which
        // it is showing: a clip that looks cut off would otherwise read as a
        // paste that will be.
        <p
          data-flux-quicklook-cliptrimmed=""
          style={{ fontSize: "var(--text-label)" }}
          className="shrink-0 text-[var(--text-tertiary)]"
        >
          Preview shortened. The whole item is what pastes.
        </p>
      )}

      <p
        aria-hidden="true"
        style={{ fontSize: "var(--text-label)" }}
        className="flex shrink-0 gap-4 text-[var(--text-tertiary)]"
      >
        <span>
          <kbd className="font-mono text-[var(--text-secondary)]">␣</kbd> close
        </span>
        <span>
          <kbd className="font-mono text-[var(--text-secondary)]">↵</kbd> paste
        </span>
      </p>
    </div>
  );
}

/** What the header's second line, and QL-14's spoken summary, call each class. */
const CLIP_BODY_LABEL = {
  text: "Text",
  link: "Link",
  image: "Image",
  files: "Files",
  unavailable: "Unavailable",
} as const;

function ClipBody({
  body,
  name,
}: {
  body: NonNullable<ReturnType<typeof clipPreviewBody>>;
  name: string;
}) {
  switch (body.type) {
    case "text":
      // Monospace and wrapped: a clip is as often a command or a key as it is
      // prose, and the one thing a preview of copied text must not do is
      // re-flow it into something that pastes differently from how it reads.
      return (
        <pre
          data-flux-quicklook-cliptext=""
          style={{ fontSize: "var(--text-label)" }}
          className="whitespace-pre-wrap break-words p-3 font-mono text-[var(--text-primary)]"
        >
          {body.text}
        </pre>
      );
    case "link":
      // The URL itself and a way to open it. Nothing is fetched — no title, no
      // favicon, no preview card: a clipboard history that reached out to every
      // link in it would be a tracking beacon the user never asked for.
      return (
        <div className="flex flex-col items-start gap-3 p-3">
          <p
            style={{ fontSize: "var(--text-label)" }}
            className="break-all font-mono text-[var(--text-primary)]"
          >
            {body.url}
          </p>
          <button
            type="button"
            tabIndex={-1}
            data-flux-quicklook-open=""
            onMouseDown={(e: MouseEvent) => e.preventDefault()}
            onClick={() => void openPath(body.url)}
            style={{ fontSize: "var(--text-label)" }}
            className="rounded-md border border-white/10 bg-white/5 px-2 py-1 text-[var(--text-secondary)] hover:bg-white/10 hover:text-[var(--text-primary)]"
          >
            Open in your browser
          </button>
        </div>
      );
    case "image":
      return <PreviewImage src={body.url} alt={name} reason="Flux could not decode this image." />;
    case "files":
      return (
        <Folder
          entries={body.files.map((path) => ({
            name: path.split(/[\\/]/u).filter(Boolean).pop() ?? path,
            is_dir: false,
            size_bytes: null,
            modified_ms: null,
          }))}
          total={body.files.length}
        />
      );
    case "unavailable":
      return <Refusal reason={body.reason} />;
  }
}

/**
 * An `<img>` that gives way to the panel's ordinary refusal (PS-16).
 *
 * Bytes the backend classified as an image are still bytes a decoder can
 * reject — a truncated download, an `.svg` the parser gives up on, a data URL
 * the shell built from a stale cache entry — and a failed `<img>` renders as
 * the browser's broken-image glyph, which is the blank pane by another name.
 */
function PreviewImage({
  src,
  alt,
  reason,
  meta,
}: {
  src: string;
  alt: string;
  reason: string;
  /** Present for a file preview, absent for a clipboard payload's image. */
  meta?: Preview["meta"];
}) {
  const [broken, setBroken] = useState(false);
  if (broken) {
    return (
      <>
        <Refusal reason={reason} />
        {meta && <MetaCard meta={meta} />}
      </>
    );
  }
  return (
    <img
      src={src}
      alt={alt}
      onError={() => setBroken(true)}
      className="mx-auto max-h-full max-w-full object-contain"
    />
  );
}

/** QL-10's terminal case, and PS-16's named refusal. Never a blank panel. */
function Refusal({ reason }: { reason: string }) {
  return (
    <p
      style={{ fontSize: "var(--text-body)" }}
      className="p-4 text-[var(--text-secondary)]"
      data-flux-quicklook-refusal=""
    >
      {reason}
    </p>
  );
}

function Body({
  preview,
  renderers,
  raw,
  onRaw,
}: {
  preview: Preview;
  renderers: Renderers | null;
  raw: boolean;
  onRaw: (next: boolean) => void;
}) {
  const { meta, body } = preview;
  switch (body.type) {
    case "image":
      // An `<img>`, never an inlined SVG: an `<img>` cannot execute script,
      // which is what makes previewing an arbitrary `.svg` safe (QL-4, QL-15).
      return (
        <PreviewImage
          src={body.url}
          alt={meta.name}
          reason="Flux could not decode this image."
          meta={meta}
        />
      );
    case "thumbnail":
      return (
        <PreviewImage
          src={body.png_data_url}
          alt={meta.name}
          reason="Flux could not draw the shell's thumbnail."
          meta={meta}
        />
      );
    case "pdf":
      return <Pdf url={body.url} name={meta.name} thumbnail={body.thumbnail_data_url} />;
    case "media":
      return body.kind === "video" ? (
        // `preload="metadata"`: the element streams the file and produces its
        // own first frame as the poster — Flux decodes nothing (QL-4, QL-11).
        <video src={body.url} controls preload="metadata" className="max-h-full w-full" />
      ) : (
        <audio src={body.url} controls preload="metadata" className="w-full p-3" />
      );
    case "folder":
      return <Folder entries={body.entries} total={body.total} />;
    case "text":
      return <Code body={body} renderers={renderers} />;
    case "markdown":
      return <Markdown body={body} renderers={renderers} raw={raw} onRaw={onRaw} />;
    case "unavailable":
      return (
        <>
          <Refusal reason={body.reason} />
          <MetaCard meta={meta} />
        </>
      );
  }
}

/**
 * WebView2's own PDF viewer (QL-5).
 *
 * `sandbox="allow-same-origin"` and nothing else, so the document cannot run
 * script or navigate anything (QL-15). If `load` has not fired within
 * `PDF_LOAD_MS` the runtime has no PDF viewer, and the fallback is the metadata
 * card with the offer to open it in the user's own reader.
 */
function Pdf({
  url,
  name,
  thumbnail,
}: {
  url: string;
  name: string;
  /** Page 1 out of the shell's thumbnail cache, or null when it has none. */
  thumbnail: string | null;
}) {
  const [late, setLate] = useState(false);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), PDF_LOAD_MS);
    return () => clearTimeout(timer);
  }, [url]);

  if (late && !loaded) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-1 p-4">
        {/* QL-5: the fallback is a picture of page 1 and an offer, not a bare
            refusal. The thumbnail is the shell's — QL-8's path — carried on the
            body so the fallback costs no second round trip. */}
        {thumbnail && (
          <img
            src={thumbnail}
            alt={name}
            className="max-h-[60%] max-w-full rounded object-contain"
          />
        )}
        <Refusal reason="This build of WebView2 has no PDF viewer." />
        <button
          type="button"
          // The one button in the panel, and it is not in the tab order: focus
          // stays in the search field (QL-14). `Enter` on the row does the same
          // thing, which is how a keyboard reaches it.
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => void openPath(decodeURIComponent(new URL(url).pathname.slice(1)))}
          style={{ fontSize: "var(--text-label)" }}
          className="rounded px-2 py-1 text-[var(--accent-text)] hover:bg-white/5"
        >
          Open {name} in your PDF reader
        </button>
      </div>
    );
  }
  return (
    <iframe
      title={name}
      src={`${url}#toolbar=0&navpanes=0`}
      sandbox="allow-same-origin"
      onLoad={() => setLoaded(true)}
      className="h-full min-h-[320px] w-full border-0"
    />
  );
}

/** QL-9: 200 entries, directories first, and the true total in the footer. */
function Folder({
  entries,
  total,
}: {
  entries: Array<{ name: string; is_dir: boolean; size_bytes: number | null; modified_ms: number | null }>;
  total: number;
}) {
  return (
    <div className="flex flex-col">
      <ul className="divide-y divide-white/5">
        {/* Keyed by position as well as name: a folder's children are unique,
            but a copied file list is not — two `report.pdf`s from different
            folders are one clipboard item with two rows. */}
        {entries.map((entry, i) => (
          <li
            key={`${i}:${entry.name}`}
            style={{ fontSize: "var(--text-label)" }}
            className="flex items-center gap-2 px-3 py-1"
          >
            <span className="min-w-0 flex-1 truncate text-[var(--text-primary)]">
              {entry.is_dir ? `${entry.name}\\` : entry.name}
            </span>
            <span className="shrink-0 font-mono text-[var(--text-tertiary)]">
              {entry.size_bytes === null ? "" : formatBytes(entry.size_bytes)}
            </span>
            <span className="w-28 shrink-0 truncate text-right font-mono text-[var(--text-tertiary)]">
              {formatDate(entry.modified_ms)}
            </span>
          </li>
        ))}
      </ul>
      <p
        style={{ fontSize: "var(--text-label)" }}
        className="px-3 py-1.5 text-[var(--text-tertiary)]"
      >
        {entries.length === total
          ? `${total} item${total === 1 ? "" : "s"}`
          : `${entries.length} of ${total.toLocaleString()} items`}
      </p>
    </div>
  );
}

/**
 * Highlighted code, head and tail (QL-6, QL-11).
 *
 * The plain text is rendered while the chunk is still in flight, so a preview
 * paints inside its budget on the very first code file of a session and gains
 * its colours a moment later rather than waiting for them.
 */
function Code({
  body,
  renderers,
}: {
  body: Extract<Preview["body"], { type: "text" }>;
  renderers: Renderers | null;
}) {
  const head = useMemo(
    () => highlighted(renderers, body.body, body.language_hint),
    [renderers, body.body, body.language_hint],
  );
  const tail = useMemo(
    () => highlighted(renderers, body.tail, body.language_hint),
    [renderers, body.tail, body.language_hint],
  );

  return (
    <div className="p-3 font-mono" style={{ fontSize: "var(--text-label)" }}>
      <Slice text={body.body} html={head} />
      {body.truncated_tail && (
        <>
          <OmittedBytes bytes={body.omitted_bytes} />
          <Slice text={body.tail ?? ""} html={tail} />
        </>
      )}
    </div>
  );
}

/**
 * One slice highlighted, or `null` for the slices that must not be.
 *
 * `null` before the chunk has landed, for an absent tail, and — QL-11's head is
 * a whole MiB — for a slice over `HIGHLIGHT_CAP`. All three render through
 * `Slice`'s plain-text branch, which is the same thing the panel shows in the
 * moment before the highlighter arrives.
 */
function highlighted(
  renderers: Renderers | null,
  text: string | null,
  language: string | null,
): string | null {
  if (!renderers || !text || text.length > HIGHLIGHT_CAP) return null;
  return renderers.highlight(text, language);
}

/** QL-11's divider, shared by the two renderers that can be cut in half.
 *  `--text-secondary` on `--popover` rather than the tertiary tier, because it
 *  has to clear 4.5:1 against every accent (QL-14) and it is content, not
 *  chrome. */
function OmittedBytes({ bytes }: { bytes: number }) {
  return (
    <p
      data-flux-quicklook-divider=""
      className="my-3 border-y border-[var(--rule)] py-1 text-center text-[var(--text-secondary)]"
    >
      … {formatBytes(bytes)} not shown …
    </p>
  );
}

/** One slice, highlighted if the chunk has landed and plain text if not. */
function Slice({ text, html }: { text: string; html: string | null }) {
  // The only `dangerouslySetInnerHTML` in the panel that takes highlighter
  // output, and highlight.js escapes every character it does not itself emit as
  // a span. The `null` branch is the ordinary React text node, which escapes.
  return html === null ? (
    <pre className="whitespace-pre-wrap break-words text-[var(--text-primary)]">{text}</pre>
  ) : (
    <pre
      className="hljs whitespace-pre-wrap break-words text-[var(--text-primary)]"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

/**
 * Markdown, rendered, with `R` toggling the source (QL-7).
 *
 * The rendered branch hands `dangerouslySetInnerHTML` output from a renderer
 * configured with `html: false` — raw HTML never entered the pipeline, so a
 * `<script>` in the file arrives here as the text `<script>`. The raw branch
 * goes through the highlighter, which is QL-7's "rendered through the code path
 * of QL-6": the same `Slice` a `.ts` file gets, and the same escaping, because
 * highlight.js emits nothing it did not itself produce.
 *
 * Over QL-11's cap a `.md` is head-and-tail like any other text file, which is
 * why the divider below states the omitted bytes rather than saying vaguely
 * that something is missing.
 */
function Markdown({
  body,
  renderers,
  raw,
  onRaw,
}: {
  body: Extract<Preview["body"], { type: "markdown" }>;
  renderers: Renderers | null;
  raw: boolean;
  onRaw: (next: boolean) => void;
}) {
  // The three reasons the source is what is shown: the user asked for it with
  // `R`, the renderer that would have replaced it has not landed yet, or the
  // document is past the cap a synchronous render is allowed to cost.
  const chunkPending = renderers === null;
  const overCap = body.body.length > HIGHLIGHT_CAP;
  const showingSource = raw || chunkPending || overCap;

  const html = useMemo(
    () => rendered(renderers, showingSource ? null : body.body),
    [renderers, showingSource, body.body],
  );
  const htmlTail = useMemo(
    () => rendered(renderers, showingSource ? null : body.tail),
    [renderers, showingSource, body.tail],
  );
  // `markdown` is not one of QL-6's 25 grammars — adding it would push the
  // highlighter chunk past its raw budget for one file type — so the hint falls
  // through to auto-detection inside the registered set. The path is what QL-7
  // specifies; the grammar list stays what QL-6 specifies.
  const rawHead = useMemo(
    () => (raw ? highlighted(renderers, body.body, "markdown") : null),
    [renderers, raw, body.body],
  );
  const rawTail = useMemo(
    () => (raw ? highlighted(renderers, body.tail, "markdown") : null),
    [renderers, raw, body.tail],
  );

  // QL-7: links are rendered but inert — a click opens the default browser
  // through the existing opener and never navigates the webview (QL-15). The
  // href is a string out of the previewed file, so only the schemes a document
  // legitimately links out with reach the opener, which hands its argument to
  // the shell.
  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    const anchor = (e.target as HTMLElement).closest("a");
    if (!anchor) return;
    e.preventDefault();
    const href = externalHref(anchor.getAttribute("href") ?? "");
    if (href) void openPath(href);
    else console.warn("flux: this link is not one Flux will open", anchor.getAttribute("href"));
  };

  // A double-click is the mouse's way to the toggle the `R` key owns; it takes
  // no focus, which is the constraint everything here is under.
  const toggle = () => onRaw(!raw);
  const divider = body.truncated_tail && <OmittedBytes bytes={body.omitted_bytes} />;

  if (showingSource) {
    return (
      <div
        className="p-3 font-mono"
        style={{ fontSize: "var(--text-label)" }}
        onDoubleClick={toggle}
      >
        <Slice text={body.body} html={rawHead} />
        {divider}
        {body.truncated_tail && <Slice text={body.tail ?? ""} html={rawTail} />}
      </div>
    );
  }
  return (
    <div className="p-3" style={{ fontSize: "var(--text-body)" }}>
      <div
        className="flux-markdown text-[var(--text-primary)]"
        onClick={onClick}
        onDoubleClick={toggle}
        dangerouslySetInnerHTML={{ __html: html ?? "" }}
      />
      {divider}
      {body.truncated_tail &&
        (htmlTail === null ? (
          // A tail past the cap while the head was under it: the source, rather
          // than nothing at all.
          <Slice text={body.tail ?? ""} html={null} />
        ) : (
          <div
            className="flux-markdown text-[var(--text-primary)]"
            onClick={onClick}
            onDoubleClick={toggle}
            dangerouslySetInnerHTML={{ __html: htmlTail }}
          />
        ))}
    </div>
  );
}

/**
 * Markdown rendered to HTML, or `null` for the source that must not be.
 *
 * The same `HIGHLIGHT_CAP` the highlighter is held to, for the same reason: the
 * parse is one synchronous pass on the thread the arrow keys are being pressed
 * on, and QL-11's head is a MiB.
 */
function rendered(renderers: Renderers | null, text: string | null): string | null {
  if (!renderers || !text || text.length > HIGHLIGHT_CAP) return null;
  return renderers.renderMarkdown(text);
}

/**
 * QL-10's card. Under a refusal, it is the whole preview, and it never fails —
 * every row below is computed from metadata the backend already read, so a
 * locked file like `C:\pagefile.sys` still draws a complete card.
 */
function MetaCard({ meta }: { meta: Preview["meta"] }) {
  const rows: Array<[string, string]> = [
    ["Size", meta.is_dir ? "—" : `${formatBytes(meta.size_bytes)} (${meta.size_bytes.toLocaleString()} bytes)`],
    ["Created", formatDate(meta.created_ms)],
    ["Modified", formatDate(meta.modified_ms)],
    ["Accessed", formatDate(meta.accessed_ms)],
    [
      "Attributes",
      [meta.read_only && "read-only", meta.hidden && "hidden", meta.system && "system"]
        .filter(Boolean)
        .join(", ") || "none",
    ],
  ];
  // QL-10's version resource, for the two extensions that carry one. Absent
  // rows are dropped rather than shown empty: "Product —" says nothing.
  if (meta.product_name) rows.unshift(["Product", meta.product_name]);
  if (meta.product_version) rows.splice(meta.product_name ? 1 : 0, 0, ["Version", meta.product_version]);

  return (
    <div className="flex gap-3 px-4 pb-4" data-flux-quicklook-meta="">
      {/* QL-10's 96 px shell icon — the same `IShellItemImageFactory` the app
          list draws from, asked for an icon rather than a thumbnail. */}
      {meta.icon_data_url && (
        <img
          src={meta.icon_data_url}
          alt=""
          width={48}
          height={48}
          className="mt-0.5 h-12 w-12 shrink-0 self-start object-contain"
        />
      )}
      <dl
        style={{ fontSize: "var(--text-label)" }}
        className="grid min-w-0 flex-1 grid-cols-[auto_1fr] gap-x-3 gap-y-1"
      >
        <dt className="text-[var(--text-tertiary)]">Path</dt>
        <dd className="flex min-w-0 items-start gap-2">
          {/* Selectable, per QL-10: the path is the thing people copy out — and
              the button beside it is so they do not have to select it at all. */}
          <span className="min-w-0 flex-1 select-text break-all font-mono text-[var(--text-secondary)]">
            {meta.path}
          </span>
          <CopyPath path={meta.path} />
        </dd>
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-[var(--text-tertiary)]">{label}</dt>
            <dd className="min-w-0 select-text break-all font-mono text-[var(--text-secondary)]">
              {value}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/**
 * QL-10's copy affordance.
 *
 * Out of the tab order and refusing focus on mousedown, like every other
 * control in the panel: focus stays in the search field (QL-14). The webview's
 * own `navigator.clipboard` rather than a new Tauri command: the overlay is a
 * localhost origin, so it is a secure context, and this is a text write behind
 * a real click — the two conditions WebView2 asks for. A refusal is logged and
 * the label simply does not change, which is the honest outcome.
 */
function CopyPath({ path }: { path: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={`Copy path of ${path}`}
      data-flux-quicklook-copy=""
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        void Promise.resolve(navigator.clipboard?.writeText(path)).then(
          () => setCopied(true),
          (e: unknown) => console.error("flux: copying the path failed", e),
        );
      }}
      style={{ fontSize: "var(--text-label)" }}
      className="shrink-0 rounded px-1.5 py-0.5 text-[var(--accent-text)] hover:bg-white/5"
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

export default QuickLook;
