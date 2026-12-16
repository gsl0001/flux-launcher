import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { AnimatePresence, motion, useReducedMotion, type Transition } from "framer-motion";

import * as generation from "../lib/generation";
import * as perf from "../lib/perf";
import * as preboot from "../lib/preboot";
import AppIcon from "./AppIcon";
import Card from "./Card";
import {
  buildCommandResults,
  buildResults,
  QueryAborted,
  usageKeyOf,
  type Result,
} from "../lib/buildResults";
import { defaultSources, toolKey, type AnySource, type ToolEntry } from "../lib/sources";
import { ENTER_VERB, KEY_PREFIX, KIND_TAG } from "../lib/kinds";
import {
  emptyList,
  freeze,
  markStale,
  moveSelection,
  receive,
  selectEdge,
  removeRows,
  selectKey,
  selectedIndex,
  selectedRow,
  startEpoch,
  SETTLE_MS,
  type ListModel,
} from "../lib/resultList";
import { useRankerWindows, useWindowsChanged } from "../lib/useWindowList";
import { useRowCapture, type CaptureTarget } from "../lib/useRowCapture";
import hide, { hideAndSettle } from "../lib/hide";
import { previewTargetFor, spacePreviews, type PreviewTarget } from "../lib/preview";
import RowActions, { actionsFor, type RowAction } from "./RowActions";
import { accessibleName, canonicalText } from "../lib/resultName";
import { FillPrompt, useFillPrompt } from "./FillPrompt";
import { useMotion } from "../lib/MotionProvider";
import { useNotify } from "../lib/notify";
import { useRefresh } from "../lib/RefreshProvider";
import { snippetsList, type Snippet } from "../lib/commands";
import { setSettingsOpener, takeStagedSnippet } from "../lib/openView";
import { snippetSource } from "../lib/sources/snippets";
import { setCopySink, setNoticeSink } from "../lib/sources/shell";
import { runCommand, type CommandEffects } from "../lib/runCommand";
import ConfirmDialog from "./ConfirmDialog";
import { CLIPBOARD_PREFIX, parseClipboard } from "../lib/customCommands";
import {
  buildClipResults,
  clipFallbackRow,
  CLIP_MIN_QUERY,
  type ClipEffects,
} from "../lib/sources/clips";
import {
  clipboardClear,
  clipboardDelete,
  clipboardList,
  clipboardPin,
  clipboardSetCapture,
  clipboardStatus,
  clipboardWrite,
  mediaControl,
  openPath,
  pasteIntoPrior,
  priorWindow,
  recordLaunch,
  runAction,
  runProgram,
  toggleMicMute,
  launchApp,
  CLIPBOARD_CHANGED_EVENT,
  type ClipStatus,
  type CustomCommand,
  type AppEntry,
  type RecentFile,
  type Usage,
  type WindowInfo,
} from "../lib/commands";
import { listen } from "@tauri-apps/api/event";

/** Where the reticle sits, in the search card's own coordinates. */
interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

/** Measurement runs after every render, so an unchanged box must not re-render. */
function sameBox(a: Box | null, b: Box) {
  return !!a && a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height;
}

/** Line weight of the bracket, px. Thin enough to be chrome, not a box. */
const STROKE = 1.5;

/**
 * How deep CL-16's fallback row counts before it stops (`"— N matches"`).
 *
 * A count and not a search: the row exists to say "there is something in your
 * history for this", and past a couple of dozen the exact number stops meaning
 * anything while the round trip keeps growing.
 */
const LIMITS_FALLBACK_PROBE = 20;

/**
 * The transition for a user who asked the OS for less motion: no animation at
 * all, so the bracket cuts to the new target.
 *
 * `MotionConfig reducedMotion="user"` was supposed to cover this and does not:
 * measured under an emulated `prefers-reduced-motion: reduce`, the bracket
 * still travelled its full ~150ms spring, because framer's reduced-motion
 * handling gates the values a component animates and not the projection that
 * drives a `layout` animation. So this reads the preference itself, exactly as
 * the ring sweep and the onboarding slide already do. `type: false` rather than
 * a zero duration, because a spring has no duration to zero out.
 */
const NO_TRAVEL: Transition = { type: false };

/**
 * How far the bracket sits outside the search field, and inside a result row.
 *
 * Outside the field it frames the instrument; inside a row it has to clear both
 * the neighbouring rows and the dropdown's own 12px corner radius, which the
 * reticle is drawn above and therefore not clipped by.
 */
const FIELD_OUTSET = 4;
const ROW_INSET = 2;

/** How long the selection must sit still before the open preview follows it
 *  (QL-3, and QL-12's 150 ms budget for a move with the preview open). */
const FOLLOW_MS = 60;

/** AX-3: how long typing has to stop before the result count is announced.
 *  A count per keystroke is a stream nobody can listen to. */
export const COUNT_MS = 250;

/**
 * KB-12: the chords `onKeyDown` below registers, as data rather than as prose.
 *
 * `lib/keys.json` is what the in-app help page renders, and
 * `SearchBar.keys.test.tsx` diffs these two lists against each other — so a key
 * bound here and left out of the help, or promised by the help and never bound,
 * fails the build. The lists are the *registration*: what each chord does is
 * asserted by the behavioural tests beside that one, not by a string.
 *
 * `Space` is here on KB-9's terms — it is bound conditionally and types a space
 * the rest of the time — and the browser's own editing keys are not, because
 * this component binds nothing for them.
 */
export const SEARCH_BAR_CHORDS = [
  "ArrowDown",
  "ArrowUp",
  "PageDown",
  "PageUp",
  "Home",
  "End",
  "ArrowRight",
  "ArrowLeft",
  "Enter",
  "Shift+Enter",
  "Ctrl+Enter",
  "Ctrl+C",
  "Ctrl+,",
  "Space",
  "Tab",
  "Escape",
  "Ctrl+ArrowUp",
  "Ctrl+ArrowDown",
  "Ctrl+Home",
  "Ctrl+End",
] as const;

/** CL-17's table, which is a different state and therefore a different list:
 *  three of these keys mean something else outside clipboard mode. */
export const CLIP_MODE_CHORDS = [
  "Ctrl+P",
  "Delete",
  "Ctrl+Shift+Delete",
  "Backspace",
  "Escape",
] as const;

/** Bumped per announcement, so deleting two rows in a row is announced twice.
 *  Identical text left in place is not a DOM change, and a live region that
 *  does not change says nothing (the same reason `notify.tsx` ids its notes). */
let nextAnnouncementId = 0;

const CORNERS = [
  { key: "tl", top: 0, left: 0, borderTopWidth: STROKE, borderLeftWidth: STROKE },
  { key: "tr", top: 0, right: 0, borderTopWidth: STROKE, borderRightWidth: STROKE },
  { key: "bl", bottom: 0, left: 0, borderBottomWidth: STROKE, borderLeftWidth: STROKE },
  { key: "br", bottom: 0, right: 0, borderBottomWidth: STROKE, borderRightWidth: STROKE },
] as const;

/**
 * The reticle — four corner brackets that mark what Enter will do.
 *
 * Corners rather than a full border or a left rail: a closed border is a box,
 * and the overlay already has boxes; a bracket is unmistakably a *marker* laid
 * over something, which is the whole claim of the design. It is drawn in the
 * accent but does not depend on hue to be seen — a 1.5px stroke against the
 * popover reads as structure at any accent luminance, which is exactly what the
 * 15% `--accent-soft` tint (1.26:1 under slate) could not do.
 *
 * One node, moved. It is mounted once in a layer above both the field and the
 * dropdown and repositioned, so framer runs a layout animation from the old box
 * to the new one; the alternative — a border switched on per row — cross-fades,
 * and a cross-fade says "this row is shaded" where travel says "the lock moved
 * here".
 *
 * The four corners carry `layout` of their own because a parent whose size
 * changes animates by scaling, and an uncorrected child would show its 1.5px
 * stroke fattening and its arms stretching mid-flight. With their own
 * projection nodes they stay square and travel to their new corner instead.
 *
 * Reduced motion needs nothing here: `MotionConfig reducedMotion="user"`
 * collapses layout animations to a jump, and since the bracket is drawn rather
 * than transformed the marker itself survives — the travel goes, the target
 * stays.
 */
function Reticle({ box, arm, transition }: { box: Box; arm: number; transition: Transition }) {
  return (
    <motion.div
      layout
      transition={transition}
      // A hook for measuring the travel from outside the app: the one thing
      // this element must do — move, and settle before the next keystroke —
      // cannot be checked by reading the code or by a unit test.
      data-flux-reticle=""
      style={{ top: box.top, left: box.left, width: box.width, height: box.height }}
      className="absolute"
    >
      {CORNERS.map(({ key, ...corner }) => (
        <motion.div
          key={key}
          layout
          transition={transition}
          style={{
            position: "absolute",
            width: arm,
            height: arm,
            borderStyle: "solid",
            borderColor: "var(--accent)",
            borderWidth: 0,
            ...corner,
          }}
        />
      ))}
    </motion.div>
  );
}

/**
 * A clipboard row's badges (CL-17).
 *
 * Words rather than icons, and the same `--text-badge` scale PS-5 gives the
 * kind badge, because all three of these are conditions the user has to *read*
 * — "partial" and "unavailable" both change what Enter will do, and a glyph
 * that has to be learned before it can warn is not a warning.
 *
 * Not the only carrier of the distinction: an unavailable row also refuses to
 * paste and says why in the strip, so a badge missed costs nothing.
 */
function ClipBadges({ clip }: { clip: NonNullable<Result["clip"]> }) {
  const badges = [
    clip.pinned && "Pinned",
    // CL-11's "two badges, not one". "Truncated" is an item that is here with a
    // piece missing; "Unavailable" is an item that is gone, and the row's own
    // title already reads "content unavailable", so the badge is not the only
    // place it is said. Both refuse to paste; "Partial" does not, which is why
    // it steps aside for either of them rather than stacking.
    clip.unavailable && "Unavailable",
    !clip.unavailable && clip.truncated && "Truncated",
    !clip.unavailable && !clip.truncated && clip.partial && "Partial",
  ].filter((badge): badge is string => typeof badge === "string");
  if (badges.length === 0) return null;
  return (
    <span
      style={{ fontSize: "var(--text-badge, var(--text-label))" }}
      className="flex shrink-0 items-center gap-1.5 text-[var(--text-tertiary)]"
    >
      {badges.map((badge) => (
        <span key={badge} className="rounded border border-white/10 px-1.5 py-0.5">
          {badge}
        </span>
      ))}
    </span>
  );
}

/**
 * SI-28's fallback: re-run a window's own executable, with no arguments.
 *
 * `runProgram` takes an argv array because a user's `/command` carries one;
 * "launch another copy of this" carries none, and spelling that out here keeps
 * the empty array out of the source's own signature.
 */
const runNewInstance = (path: string) => runProgram(path, []);

/** The real bridge, gathered once. `runCommand` takes its effects as
 *  parameters so a test can hand it fakes; this is what the app hands it. */
const COMMAND_EFFECTS: Omit<CommandEffects, "openSettings"> = {
  openPath,
  launchApp,
  runProgram,
  runAction: (id) => runAction(id as Parameters<typeof runAction>[0]),
  mediaControl,
  toggleMicMute,
};

interface SearchBarProps {
  apps: AppEntry[];
  /** The user's own `/commands`, from the config. */
  commands: CustomCommand[];
  recents: RecentFile[];
  /** The open windows, kept warm by the store (SI-6). The whole point of the
   *  pool: a window that matches usually beats launching a second copy. */
  windows?: WindowInfo[];
  /** How many monitors are attached — the SI-32 `Display 2` badge. */
  monitors?: number;
  /** Launch history from `get_usage`; `{}` ranks by match score alone. */
  usage: Usage;
  /** True while the app index is still being read, so an empty result pool is
   *  "not yet" rather than "nothing" — see `buildResults`. */
  indexing: boolean;
  query: string;
  onQueryChange: (query: string) => void;
  /** While true, picking an app pins it instead of launching it. */
  addMode: boolean;
  onPin: (path: string) => void;
  onOpenSettings: () => void;
  /** Owned by Overlay so the "+ Add" pin tile can focus the bar. */
  inputRef: RefObject<HTMLInputElement | null>;
  /** `FluxConfig.audio_keep_comms_device` (AU-3), on its way to the action
   *  source: with it on, an audio output row offers "Set X as the
   *  communications device" on `Ctrl+Enter`. */
  keepCommsDevice?: boolean;
  /** `FluxConfig.sources` (ST-4 §4.2). A source switched off is not registered
   *  at all (SI-13), and the `web` key governs the fallback row rather than a
   *  source — see `buildResults`. Absent means every source is on. */
  sourceSwitches?: Record<string, boolean>;
  /** Extra sources appended to `defaultSources` — the seam a test uses to hand
   *  the pool a deliberately slow source, and nothing in the app passes it. */
  extraSources?: AnySource[];

  // Quick Look (04, QL-1…QL-3; 05, KB-7, KB-9, KB-10). The panel is mounted by
  // Overlay, beside the results, because it is a sibling of the whole search
  // card rather than a child of the dropdown (PS-14). What the bar owns is the
  // keyboard: which key opens it, which closes it, and keeping it pointed at
  // the highlighted row.
  /** Whether the preview panel is open right now. */
  previewOpen?: boolean;
  /** Open/update with a target, or close with `null`. */
  onPreviewChange?: (target: PreviewTarget | null) => void;
  /** KB-7: `Ctrl+↑/↓` and `Ctrl+Home/End` scroll the panel from here, because
   *  focus never leaves this input (QL-14). */
  onPreviewScroll?: (cmd: "up" | "down" | "start" | "end") => void;
  /** `quicklook_space_always` (QL-1): Space previews unconditionally. */
  quicklookSpaceAlways?: boolean;
}

export function SearchBar({
  apps,
  commands,
  recents,
  windows,
  monitors,
  usage,
  indexing,
  query,
  onQueryChange,
  addMode,
  onPin,
  onOpenSettings,
  inputRef,
  keepCommsDevice = false,
  sourceSwitches,
  extraSources,
  previewOpen = false,
  onPreviewChange,
  onPreviewScroll,
  quicklookSpaceAlways = false,
}: SearchBarProps) {
  const { dropdown, reticle } = useMotion();
  const notify = useNotify();
  const [list, setList] = useState<ListModel>(() => emptyList(0));
  /**
   * SI-70: the query whose collapsed row `→` has opened, or null.
   *
   * The query it belongs to rather than a bare boolean, so it expires by simply
   * no longer matching. A boolean needed an effect to reset it on every
   * keystroke, and that effect ran *after* the pipeline's, so every keystroke
   * following an expansion cost two epochs: one for the new query and one for
   * the reset. One-way for its query — a second `→` does not toggle back.
   */
  const [expandedFor, setExpandedFor] = useState<string | null>(null);
  const expanded = expandedFor === query;
  const refreshKey = useRefresh();
  const reducedMotion = useReducedMotion();
  const layerRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<(HTMLLIElement | null)[]>([]);
  const [box, setBox] = useState<Box | null>(null);

  // The bar is the overlay's entry point, so every showing lands in it.
  useEffect(() => {
    // PA-32: replay anything typed before React mounted. `drain` returns "" on
    // every showing but the first, and retires the buffer either way so it
    // cannot keep the keyboard.
    const buffered = preboot.drain();
    if (buffered) onQueryChange(buffered);
    inputRef.current?.focus();
    // `onQueryChange` is deliberately not a dependency: this must run once per
    // showing, and a parent that re-creates the callback would otherwise steal
    // focus back mid-type.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey, inputRef]);

  /**
   * SI-16's pool material, fetched once per showing rather than per epoch.
   *
   * `snippetSource` will fetch for itself when handed nothing, and that is a
   * bridge round trip on every keystroke (SI-85). A showing is the right grain:
   * the editor is in Settings, so the set cannot change while the overlay is
   * up, and `refreshKey` bumps on every show.
   */
  const [snippets, setSnippets] = useState<Snippet[]>([]);
  useEffect(() => {
    let live = true;
    snippetsList()
      .then((list) => {
        if (live) setSnippets(list);
      })
      // An empty list, not a broken overlay: every other source still answers.
      .catch((e) => console.error("flux: could not load snippets", e));
    return () => {
      live = false;
    };
  }, [refreshKey]);

  /** SN-9's `{name}` question, asked inline above the results. */
  const fill = useFillPrompt();

  /**
   * SN-10 step 2: the snippet this showing was opened *for*, if any.
   *
   * Taken on the showing and held until the snippet set it names has arrived,
   * because the two land in either order: the stage is set before the window is
   * shown and the list is fetched after.
   */
  const [staged, setStaged] = useState<string | null>(null);
  useEffect(() => setStaged(takeStagedSnippet()), [refreshKey]);

  useEffect(() => {
    if (!staged) return;
    const snippet = snippets.find((s) => s.id === staged);
    // Not found *yet* is the ordinary case on the first pass — the list is
    // still in flight — so the id is held rather than dropped. A list that has
    // arrived without it means the snippet was deleted between the keystroke
    // and the showing, and there is nothing to ask about.
    if (!snippet) {
      if (snippets.length) setStaged(null);
      return;
    }
    setStaged(null);
    // The same verb the row runs, through the same source, so the prompt loop,
    // the exclusions and the `Ctrl+Enter` sibling are one implementation.
    void snippetSource([snippet], { promptFill: fill.promptFill })
      .toResult(snippet)
      .primary()
      .catch((e) => {
        console.error("flux: could not expand the staged snippet", staged, e);
        notify(e instanceof Error && e.message ? e.message : "That snippet could not be expanded.");
      });
  }, [staged, snippets, fill.promptFill, notify]);

  const tools: ToolEntry[] = useMemo(
    () => [
      { label: "Terminal", run: () => runAction("terminal") },
      { label: "Calculator", run: () => runAction("calculator") },
      { label: "Settings", run: () => runAction("settings_app") },
      { label: "Snipping Tool", run: () => runAction("snipping") },
    ].map<ToolEntry>(({ label, run }) => ({
      key: toolKey(label),
      name: label,
      detail: "Tool",
      run,
    })).concat({
      key: toolKey("flux-settings"),
      name: "Flux Settings",
      detail: "Flux",
      run: onOpenSettings,
      keepOpen: true,
    }),
    [onOpenSettings],
  );

  // The registry (SI-4). Windows, settings, snippets and actions join it in
  // `defaultSources`, not here — this component knows how many sources there
  // are only in the sense that it hands them their effects.
  /** SI-25: window groups `→` has expanded, cleared when the query changes —
   *  an expansion is an answer to one question, not a standing preference. */
  const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => setExpandedGroups(new Set()), [query]);

  // SI-74: the ranker's view of the window list, whose identity changes only
  // when something the ranker reads does. The prop itself is a fresh array on
  // every store emission — ten a second while a window is being dragged — and
  // memoising the sources on *that* restarted the search epoch just as often,
  // aborting every out-of-process source and clearing the settle timer before it
  // could fire, so the list never froze. See `useRankerWindows`.
  const rankedWindows = useRankerWindows(windows);

  /** The live window list, for the one reader that must not be in a dependency
   *  list: `clipEffects` is memoised, and this prop is a fresh array ten times a
   *  second while a window is being dragged (see `useRankerWindows`). */
  const windowsRef = useRef<WindowInfo[]>(windows ?? []);
  // In an effect rather than during the render: its one reader is an async
  // callback, which cannot run between a render and the effect that follows
  // it, and a ref written while rendering is a write React is allowed to throw
  // away and redo.
  useEffect(() => {
    windowsRef.current = windows ?? [];
  }, [windows]);

  /**
   * KB-6's actions menu, or null. Keyed on the row it was opened for so a list
   * that re-ranks under it closes rather than pointing at whatever now sits at
   * that index — the one way a menu could run the wrong verb.
   */
  const [menu, setMenu] = useState<{
    key: string;
    actions: RowAction[];
    active: number;
  } | null>(null);
  useEffect(() => setMenu(null), [query]);
  const closeMenu = useCallback(() => {
    setMenu(null);
    inputRef.current?.focus();
  }, [inputRef]);

  const sources = useMemo<AnySource[]>(
    () => [
      ...defaultSources({
        apps,
        recents,
        tools,
        windows: rankedWindows,
        monitors,
        expandedGroups,
        launchApp,
        openPath,
        runProgram: runNewInstance,
        keepCommsDevice,
        // SN-9: without these two the shipped overlay has a snippet source that
        // cannot answer a `{name}` placeholder and tells the user to open
        // Settings instead. `promptFill` is stable across renders, so the
        // source array is not rebuilt for it.
        snippets,
        promptFill: fill.promptFill,
        sources: sourceSwitches,
      }),
      ...(extraSources ?? []),
    ],
    [
      apps,
      recents,
      tools,
      rankedWindows,
      monitors,
      expandedGroups,
      keepCommsDevice,
      sourceSwitches,
      extraSources,
      snippets,
      fill.promptFill,
    ],
  );

  // ---------------------------------------------------------------------
  // Clipboard mode (CL-15 – CL-20, SI-13 – SI-15)
  // ---------------------------------------------------------------------

  /**
   * The clipboard query behind `//`, or `null` when this is an ordinary search.
   *
   * `""` and `null` are different answers and everything below depends on it:
   * `""` is the mode with nothing typed, which lists the history by recency.
   *
   * Never in add-mode, for the same reason `/` is not: that mode exists to pin
   * an app, and a clip is not one.
   */
  const clipQuery = addMode ? null : parseClipboard(query);
  const clipMode = clipQuery !== null;

  /**
   * The query KB-9's space rule is asked about: the text the user is editing,
   * which inside clipboard mode is what is behind `//` rather than the prefix
   * that put them there.
   *
   * The rule is unchanged — Space previews when it cannot be part of the query
   * — but "the query" has to mean the same thing to the rule as it does to the
   * user. Reading the raw field would make an empty clipboard query look like
   * the two-character query `//`, and Space would type a space into the mode's
   * resting state, where CL-17 says it previews.
   */
  const editedQuery = clipQuery ?? query;
  const caretInEditedQuery = (caret: number | null) =>
    caret === null ? null : caret - (query.length - editedQuery.length);

  /**
   * CL-9 / OB-7 / SI-13: capture is off until the user answers the question,
   * and while it is off the source is not registered at all rather than
   * registered and returning nothing.
   *
   * `null` while the status is in flight, so the mode's empty state does not
   * flash the consent question at a user who already answered it. Read once per
   * showing and again whenever the mode is entered, because Settings can change
   * it from under this component.
   */
  const [clipStatus, setClipStatus] = useState<ClipStatus | null>(null);
  const captureOn = clipStatus?.enabled ?? null;
  /** Read inside the effect below so "have we ever asked?" does not put the
   *  status in that effect's dependency list and re-ask on every answer. */
  const captureRef = useRef<boolean | null>(null);
  captureRef.current = captureOn;
  const readClipStatus = useCallback(() => {
    clipboardStatus().then(setClipStatus, (e) =>
      // A status that will not load is not worth a strip: the mode still works,
      // and the empty state falls back to "capture is off", which is the safe
      // reading of "we do not know".
      console.error("flux: could not read the clipboard status", e),
    );
  }, []);
  useEffect(() => {
    if (clipMode || captureRef.current === null) readClipStatus();
  }, [clipMode, refreshKey, readClipStatus]);

  /**
   * The clipboard store changed under an open list (CL-10).
   *
   * Only while the mode is open: outside it the event is about rows nobody is
   * looking at, and a re-render per copy would be a re-render per Ctrl+C the
   * user makes anywhere on the machine.
   */
  const [clipRevision, setClipRevision] = useState(0);
  /** CL-17's `Ctrl+Shift+Delete`, which is *not* KB-11's carve-out. */
  const [confirmClear, setConfirmClear] = useState(false);
  /**
   * KB-14 / KB-15's polite live region.
   *
   * One string, replaced. The region itself is always in the DOM — KB-14's
   * acceptance is explicit that it must be present *before* the text arrives,
   * because a region inserted with its content is not announced at all.
   */
  const [announcement, setAnnouncement] = useState({ id: 0, text: "" });
  /** AX-3's pending count, held so an outcome can outrank it — see below. */
  const countTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const announce = useCallback((text: string) => {
    // "Copied." and "Switched to Notepad." are answers to something the user
    // just did; a result count is background. A count scheduled a moment before
    // the action would otherwise land on top of the outcome 250 ms later and
    // the user would hear the wrong one, so the outcome cancels it.
    clearTimeout(countTimer.current);
    setAnnouncement({ id: ++nextAnnouncementId, text });
  }, []);
  useEffect(() => {
    if (!clipMode) return;
    let live = true;
    let stop: (() => void) | undefined;
    listen(CLIPBOARD_CHANGED_EVENT, () => setClipRevision((n) => n + 1))
      .then((unlisten) => {
        if (live) stop = unlisten;
        else unlisten();
      })
      .catch((e) => console.error("flux: clipboard change listener failed", e));
    return () => {
      live = false;
      stop?.();
    };
  }, [clipMode]);

  /**
   * SI-14's "the source app's cached icon", by exe base name.
   *
   * Built off the app index rather than through a new command: a clip records
   * the exe it was copied from and the index already holds an extracted icon
   * for every app it found, so the lookup is a map rather than a round trip on
   * every row. An app the index never saw — a portable exe, an installer —
   * falls through to SI-14's type glyph.
   */
  const appIcons = useMemo(() => {
    const byExe = new Map<string, string>();
    for (const app of apps) {
      if (!app.icon) continue;
      const exe = app.target.split(/[\\/]/u).pop()?.toLowerCase();
      if (exe?.endsWith(".exe") && !byExe.has(exe)) byExe.set(exe, app.icon);
    }
    return byExe;
  }, [apps]);

  /**
   * CL-18 and CL-17's `Shift+Enter`, as the two verbs a clip row carries.
   *
   * The write happens *before* the hide on purpose (CL-18): a clipboard that
   * would not open is a failure the user can still be told about and has lost
   * nothing to, while everything after the hide has no surface left and reports
   * through FR-4 instead.
   */
  const clipEffects = useMemo<ClipEffects>(
    () => ({
      load: (q, limit) => clipboardList(q || undefined, limit),
      now: Date.now(),
      paste: async (row, plain) => {
        // Read the target *before* anything hides. `hide()` clears FR-1's
        // record — that is the guarantee that stops a later path pasting into
        // the window of a showing that has long since ended — so the handle has
        // to be in hand by the time step 3 runs.
        const target = await priorWindow();
        // Step 1–2. Throwing here reaches `pick`, which keeps the overlay up
        // and names the failure.
        await clipboardWrite(row.id, plain);
        // KB-15's `"Pasted into Notepad."`, said before the overlay goes for
        // the same reason WS-50's is: a live region in a hidden window is not
        // read. The app's name comes from the window list this component was
        // already handed — `priorWindow` answers with a handle, and a handle is
        // not something to read out.
        const into = windowsRef.current.find((w) => w.hwnd === target);
        // Step 3's first half: WS-7's one documented exception (FR-2). The
        // overlay has to be gone before the paste target comes forward, or the
        // synthetic Ctrl+V lands in the overlay.
        await hideAndSettle();
        try {
          await pasteIntoPrior(target ?? 0);
          announce(into?.exe_name ? `Pasted into ${into.exe_name}.` : "Pasted.");
        } catch (e) {
          // FR-4: there is no strip left to write to. Rust raised the tray
          // tooltip at the moment of the failure and queued the same sentence
          // for the next showing; this line is for the log, not the user.
          console.error("flux: could not paste into the prior window", e);
        }
      },
      copy: async (row) => {
        await clipboardWrite(row.id, false);
        hide();
      },
      appIcon: (exe) => (exe ? (appIcons.get(exe.toLowerCase()) ?? null) : null),
    }),
    // `clipRevision` is in the list so a copy landing under an open list
    // rebuilds the source and re-asks the store; `now` is re-taken with it, so
    // the "4m ago" subtitles age rather than freezing at mode entry.
    [clipRevision, appIcons],
  );

  /**
   * CL-16: the general pool's one clipboard row, and the only clipboard content
   * the pool ever knows about.
   *
   * Absent entirely while capture is off (SI-13) and absent when the history
   * holds no match, because "0 matches" is a row that costs a line and answers
   * nothing.
   */
  const clipFallback = useMemo(
    () =>
      captureOn
        ? async (q: string) => {
            const matches = await clipboardList(q, LIMITS_FALLBACK_PROBE);
            if (matches.length === 0) return null;
            return clipFallbackRow(q, matches.length, () =>
              onQueryChange(`${CLIPBOARD_PREFIX}${q}`),
            );
          }
        : undefined,
    [captureOn, onQueryChange],
  );

  // A `/` query is a different question, so it gets a different answer: only
  // commands, no apps and no files. `buildCommandResults` returns null when the
  // query is not one, which is what falls through to the ordinary search below.
  //
  // Not in `addMode`: that mode exists to pin an app, and a command is not one.
  const commandRows = useMemo<Result[] | null>(
    () =>
      addMode
        ? null
        : buildCommandResults({
            query,
            commands,
            usage,
            now: Date.now(),
            run: (command, args) =>
              runCommand(command, args, {
                ...COMMAND_EFFECTS,
                // The one effect that is a prop rather than a Tauri call, so it
                // joins the bundle here instead of at module scope.
                openSettings: async () => onOpenSettings(),
              }),
          }),
    [query, commands, usage, addMode, onOpenSettings],
  );

  // Every keystroke is a new epoch (SI-72, PA-33): the previous one's sources
  // are hard-cancelled through their `AbortSignal`, and any answer that arrives
  // for it afterwards is discarded by `receive` before it touches state.
  //
  // The ranking itself lives in `buildResults`, where it can be tested without a
  // rendered component; the freeze/append rules live in `resultList`, where they
  // can be tested without a clock. What this effect owns is only the epoch, the
  // cancellation and the 250 ms settle.
  const epochRef = useRef(0);
  const lastQueryRef = useRef<string | null>(null);
  useEffect(() => {
    const epoch = ++epochRef.current;
    // Only a change to the query text is a new question (PA-34). An expansion,
    // or a prop arriving, restarts the epoch without dropping what the user has
    // already committed to.
    const keepList = lastQueryRef.current === query;
    lastQueryRef.current = query;
    // PA-33: tell Rust which epoch is live before any source is asked, so a
    // command still running for the previous one can abandon it rather than
    // finish and have its answer thrown away.
    generation.announce(epoch);
    setList((model) => startEpoch(model, epoch, { keepList }));

    if (commandRows) {
      // Slash mode answers from memory, so there is nothing to cancel and
      // nothing to settle.
      setList((model) => receive(model, epoch, commandRows));
      return;
    }

    const controller = new AbortController();
    const apply = (rows: Result[]) =>
      setList((model) => receive(model, epoch, rows));

    // Clipboard mode is exclusive, exactly as slash mode is (CL-16): the pool
    // is not consulted at all, and nothing but clips can appear. It has its own
    // driver because `buildResults` answers `[]` to an empty query and an empty
    // clipboard query is this mode's resting state — the recency list.
    if (clipQuery !== null) {
      // SI-15's floor. Answered here rather than by returning nothing from the
      // source, so the keep-typing hint can take the list's place instead of
      // the mode looking like it has lost the user's history.
      if (clipQuery.length > 0 && clipQuery.length < CLIP_MIN_QUERY) {
        apply([]);
        return () => controller.abort();
      }
      if (!captureOn) {
        // SI-13: a disabled source is not registered at all. The mode still
        // opens — that is where OB-7's question lives — but nothing is asked.
        apply([]);
        return () => controller.abort();
      }
      void buildClipResults({ query: clipQuery, effects: clipEffects, signal: controller.signal })
        .then((rows) => {
          if (!controller.signal.aborted) apply(rows);
        })
        .catch((e) => console.error("flux: the clipboard list failed", e));
      const clipSettle = setTimeout(() => setList(freeze), SETTLE_MS);
      return () => {
        controller.abort();
        clearTimeout(clipSettle);
      };
    }

    void buildResults({
      query,
      sources,
      usage,
      now: Date.now(),
      addMode,
      indexing,
      expanded,
      webFallback: sourceSwitches?.web !== false,
      openPath,
      clipFallback,
      signal: controller.signal,
      onPartial: apply,
    })
      .then(apply)
      .catch((e) => {
        // A superseded epoch rejects rather than resolving empty, so there is
        // nothing to report and nothing to render. Anything else is a real
        // failure of the whole pipeline — individual sources are caught inside
        // `buildResults` and logged there — and swallowing it silently is how a
        // dropdown that has stopped answering looks exactly like one with
        // nothing to say.
        if (e instanceof QueryAborted) return;
        console.error("flux: search failed", e);
      });

    // Settle: a user who pauses to read never sees a re-sort, even without
    // touching the keyboard (SI-74).
    const settle = setTimeout(() => setList(freeze), SETTLE_MS);

    return () => {
      controller.abort();
      clearTimeout(settle);
    };
  }, [
    query,
    sources,
    usage,
    addMode,
    indexing,
    expanded,
    commandRows,
    sourceSwitches,
    clipQuery,
    captureOn,
    clipEffects,
    clipFallback,
  ]);

  // SI-75: a window that closed under a frozen list is dimmed where it is, not
  // removed. Removing it would shift every row below it under a cursor that is
  // already on one of them — the exact defect the freeze exists to fix — so the
  // store's change event marks rather than rebuilds. The rows keep their
  // identity, their order and their index, and `pick` reports the row instead
  // of launching something else.
  useWindowsChanged((live) => {
    const alive = new Set(live.map((w) => w.hwnd));
    setList((model) => {
      const gone = model.rows
        .filter((row) => row.window !== undefined && !alive.has(row.window.hwnd))
        .map((row) => row.key);
      return gone.length === 0 ? model : markStale(model, gone);
    });
  });

  const results = list.rows;
  const active = Math.max(0, selectedIndex(list));

  /**
   * AX-3: how many results there are, politely, 250 ms after typing stops.
   *
   * Debounced rather than announced per keystroke: at 60 wpm a per-keystroke
   * count is five sentences a second, which a screen reader either queues or
   * cuts off — and either way the user never hears the number that is true. The
   * timer restarts when a slow source appends (SI-73), so what is announced is
   * the settled count rather than the first partial one.
   *
   * Silent while a mode owns the region (KB-14) and silent on an empty query,
   * where there is no search and so no count.
   */
  useEffect(() => {
    if (clipMode || !query) return;
    countTimer.current = setTimeout(
      () => announce(`${results.length} result${results.length === 1 ? "" : "s"}`),
      COUNT_MS,
    );
    const timer = countTimer.current;
    return () => clearTimeout(timer);
  }, [announce, clipMode, query, results.length]);

  // QL-2: while the preview is open the arrows keep moving the selection and
  // the preview follows it — the behaviour the Windows preview pane gets wrong.
  //
  // Debounced, because a user holding `↓` moves faster than a file can be read:
  // the panel is repointed once the selection settles rather than once per
  // keystroke, and `Pane` drops any answer that arrives for a row the selection
  // has already left (QL-3).
  const selectedTarget = previewTargetFor(results[active]);
  const selectedPath = selectedTarget?.path ?? null;
  useEffect(() => {
    if (!previewOpen || !onPreviewChange) return;
    // An empty list is "the pool is being rebuilt", not "the selection moved
    // off": every keystroke starts a new epoch whose rows arrive a tick later
    // (`startEpoch`), and closing the panel on that would make it flicker shut
    // on any re-query while it is open.
    if (results.length === 0) return;
    // A move onto a row with nothing to preview closes the panel rather than
    // leaving the previous file's contents under a different highlighted row.
    if (!selectedPath) {
      onPreviewChange(null);
      return;
    }
    const timer = setTimeout(() => onPreviewChange(selectedTarget), FOLLOW_MS);
    return () => clearTimeout(timer);
    // `selectedPath` rather than the object: the target is rebuilt every render
    // and only its path decides whether the panel is pointed somewhere new.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewOpen, selectedPath, results.length, onPreviewChange]);

  // KB-10 layer 3 and QL-2: typing any character closes the preview and returns
  // to the query. Wrapped here rather than in every caller, so the one place
  // the query changes is the one place the preview is dismissed.
  const changeQuery = (next: string) => {
    if (previewOpen) onPreviewChange?.(null);
    onQueryChange(next);
  };

  // WS-26: only the *selected* row's window is captured, after 120 ms of stable
  // selection and at most once per 400 ms. Arrowing through twenty window
  // results photographs nothing.
  const selected = selectedRow(list);
  const captureTarget = useMemo<CaptureTarget | null>(() => {
    const facts = selected?.window;
    if (!facts || selected?.stale) return null;
    return { hwnd: facts.hwnd, identity_key: facts.identityKey, minimized: facts.minimized };
  }, [selected?.window, selected?.stale]);
  const selectedShot = useRowCapture(captureTarget);

  const pick = async (result: Result) => {
    // "Indexing apps…" is a status line that happens to be shaped like a row.
    // Falling through would clear the query the user is waiting on an answer to
    // and then hide the overlay on a `run` that does nothing.
    if (result.hint) return;
    // SI-75: a row whose target is gone stays where it is and says so, rather
    // than being removed under the cursor or launching something else.
    if (result.stale) {
      notify(`${result.name} is no longer there.`);
      return;
    }
    if (addMode) {
      // Pinning is not launching, so it must not colour the ranking.
      if (result.pinPath) onPin(result.pinPath);
      return;
    }
    onQueryChange("");
    // QL-2: Enter launches the previewed item and closes everything.
    if (previewOpen) onPreviewChange?.(null);
    try {
      // WS-7, and it is an invariant rather than an accident of order: the
      // overlay is hidden *after* this resolves, never before. Flux's ownership
      // of the foreground is what makes step 4 of the switch chain work, so
      // hiding first would drop the foreground and leave the chain limping
      // through its slower steps. Section 04's focus *return* is the one
      // documented exception, and it is not this call site.
      await result.run();
    } catch (e) {
      // Staying open is the honest response: the overlay is the only place
      // this could ever be reported, and hiding would look like success.
      // Staying open is not enough on its own, though — an overlay that sits
      // there is also what a click that never registered looks like — so the
      // failure is named. The result's own name, because "a file" and "an app"
      // fail for different reasons and the user knows which one they picked.
      // A source that composed its own sentence (SI-43: "…will not be offered
      // again this session") gets to keep it; the generic line is the fallback.
      console.error("flux: could not run search result", result.key, e);
      notify(
        e instanceof Error && e.message ? e.message : `${result.name} could not be opened.`,
      );
      return;
    }
    // WS-50: a switch that worked says which window it landed on, and says so
    // *before* the overlay goes — the region has to be in the DOM for the
    // sentence to be read. The two wordings are the two outcomes a user can
    // feel: a window that was already on screen came forward, and one that was
    // minimized had to be restored first. Both facts are on the row, which is
    // why this reads the row rather than the switch chain's return value.
    //
    // The succeeded wording names the app and then the window: "Switched to
    // Visual Studio Code, spec.md." The app is the head of the row's `detail`,
    // which windows compose as `app · badges`, so the badges are dropped and
    // the app survives. A row with no app to name falls back to the title
    // alone rather than announcing a stray comma.
    if (result.window) {
      const app = result.detail.split(" · ")[0];
      announce(
        result.window.minimized
          ? `Restored and switched to ${result.name}.`
          : app
            ? `Switched to ${app}, ${result.name}.`
            : `Switched to ${result.name}.`,
      );
    }
    // Deliberately not awaited: a ranking hint is never worth delaying — or
    // failing — a launch that already succeeded.
    //
    // An alternate verb records under the row's own key, not a key of its own:
    // `Shift+Enter` on Chrome is still the user choosing Chrome, and frecency
    // ranks rows, not verbs. Splitting them would halve the count on the row
    // and rank nothing better.
    //
    // SI-7: and "the row's own key" is not always `result.key`. A window has no
    // launch history of its own and never accrues one — handles recycle within
    // minutes — so switching to a window is recorded under the *owning app's*
    // key, which is what makes a habit of switching to Chrome rank Chrome
    // higher whether the answer is a window or the app itself. `null` means
    // there is nothing to record at all.
    const usageKey = usageKeyOf(result);
    if (usageKey) {
      void recordLaunch(usageKey).catch((e) =>
        console.error("flux: could not record launch", usageKey, e),
      );
    }
    if (!result.keepOpen) hide();
  };

  /**
   * `Enter`, `Shift+Enter`, `Ctrl+Enter` (KB-8).
   *
   * The alternates come off the row itself, named by their modifier, so a
   * source declares its verbs and no key handler has to know what kind it is
   * offering. T11 owns the rest of the keyboard model; this is the dispatch it
   * binds to.
   */
  const activate = (result: Result, e: KeyboardEvent<HTMLInputElement>) => {
    const alternate = e.shiftKey
      ? result.alternates?.shift
      : e.ctrlKey
        ? result.alternates?.ctrl
        : undefined;
    // A "—" cell in the matrix means the modifier does nothing, not that it
    // falls through to the primary verb: Shift+Enter on a row with no alternate
    // must not silently launch the thing.
    if ((e.shiftKey || e.ctrlKey) && !alternate) return;
    if (!alternate) return pick(result);
    return pick({ ...result, run: alternate.run });
  };

  // KB-14: a mode change is announced, and the input's label changes with it.
  useEffect(() => {
    if (!clipMode) {
      announce("");
      return;
    }
    const items = clipStatus?.items ?? 0;
    announce(`Clipboard history. ${items} item${items === 1 ? "" : "s"}.`);
  }, [announce, clipMode, clipStatus?.items]);

  /**
   * KB-6's copy, and KB-15's announcement of it.
   *
   * The overlay stays up — copying is not launching — so the outcome has
   * somewhere to be said, and "Copied." is said once through the polite region
   * rather than through the failure strip, which is assertive and is for
   * failures. A clipboard that refuses is one.
   */
  const copyText = useCallback(
    async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        announce("Copied.");
      } catch (e) {
        console.error("flux: could not copy the row's text", e);
        notify("That could not be copied.");
      }
    },
    [announce, notify],
  );

  /**
   * The same path for the copy *alternates* (KB-8's `Ctrl+Enter` on a folder,
   * on the web row and on a settings row).
   *
   * Those three wrote to the clipboard from inside their own `run` and said
   * nothing, so the identical outcome was announced or silent depending on
   * which key reached it. A source cannot import a component, so the sink is
   * installed here and read there — `sources/shell.ts` holds it.
   */
  useEffect(() => {
    const previous = setCopySink(copyText);
    return () => void setCopySink(previous);
  }, [copyText]);

  /**
   * The same arrangement for a verb that worked but not as its label promised
   * — KB-8's web row falling back to an ordinary window when Flux does not know
   * the browser's private-window switch.
   */
  useEffect(() => {
    const previous = setNoticeSink(notify);
    return () => void setNoticeSink(previous);
  }, [notify]);

  /**
   * SI-17: how a snippet row reaches Settings.
   *
   * Settings is a view of this same window, so Shift+Enter on a snippet is a
   * view swap rather than a Rust request, and the swap belongs to App. A source
   * cannot import a component, so the opener is installed here for the same
   * reason the copy sink is, and taken down on unmount so a closure over a dead
   * overlay cannot be called.
   */
  useEffect(() => {
    const previous = setSettingsOpener(() => onOpenSettings());
    return () => void setSettingsOpener(previous);
  }, [onOpenSettings]);

  /** `clip:<id>` back to the id the store knows the item by. */
  const clipIdOf = (row: Result) => row.key.slice(KEY_PREFIX.clip.length);

  /** CL-17's `Delete`: one row, immediately, no confirmation. KB-11 names this
   *  as its single carve-out — the undo is a re-copy. */
  const removeClip = async (row: Result) => {
    try {
      await clipboardDelete(clipIdOf(row));
      setList((model) => removeRows(model, [row.key]));
      setClipRevision((n) => n + 1);
      announce("Deleted.");
    } catch (e) {
      notify(e instanceof Error && e.message ? e.message : "That item could not be deleted.");
    }
  };

  /** CL-17's `Ctrl+P`. The store refuses past the pinned ceiling and says so in
   *  its own words, which is why the message is not composed here. */
  const togglePin = async (row: Result) => {
    const pinned = !row.clip?.pinned;
    try {
      await clipboardPin(clipIdOf(row), pinned);
      setClipRevision((n) => n + 1);
      announce(pinned ? "Pinned." : "Unpinned.");
    } catch (e) {
      notify(e instanceof Error && e.message ? e.message : "That item could not be pinned.");
    }
  };

  /**
   * KB-10's layer 4, as a function rather than a line inside one key handler.
   *
   * The mode has two states that hold focus somewhere other than the field —
   * OB-7's consent question, whose "Turn on" button takes focus on open, and
   * the empty state beside it — and Esc pressed there used to walk past every
   * layer to App's window listener and hide the overlay. Two callers, one
   * behaviour, and the field gets the caret back because that is where the mode
   * left it.
   */
  const leaveClipMode = () => {
    if (previewOpen) onPreviewChange?.(null);
    onQueryChange(clipQuery ?? "");
    inputRef.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // CL-17's table. Handled ahead of the shared model because three of these
    // keys mean something else outside the mode — `Delete` is text editing,
    // `Backspace` is text editing, and `Esc` peels a different layer.
    if (clipMode) {
      const row = selectedRow(list);
      // Bulk deletion is not KB-11's carve-out: it confirms, and the dialog
      // says pinned items go too.
      if (e.key === "Delete" && e.ctrlKey && e.shiftKey) {
        e.preventDefault();
        setConfirmClear(true);
        return;
      }
      if (e.key === "Delete" && !e.ctrlKey && !e.shiftKey && row?.clip) {
        e.preventDefault();
        void removeClip(row);
        return;
      }
      if ((e.key === "p" || e.key === "P") && e.ctrlKey && row?.clip) {
        e.preventDefault();
        void togglePin(row);
        return;
      }
      // CL-17: `Backspace` on an empty query leaves the view rather than
      // eating the second slash and dropping the user into command mode.
      if (e.key === "Backspace" && query.trimStart() === CLIPBOARD_PREFIX) {
        e.preventDefault();
        if (previewOpen) onPreviewChange?.(null);
        onQueryChange("");
        return;
      }
      // KB-10 layer 4, which sits *above* layer 5: the mode is peeled before
      // the query is cleared. What is left is the text the user typed, now an
      // ordinary search — "return to ordinary search", literally. An open
      // preview is layer 3 and goes first, below.
      if (e.key === "Escape" && !previewOpen) {
        e.preventDefault();
        e.stopPropagation();
        leaveClipMode();
        return;
      }
    }
    // KB-5: Settings, in this window, from any state of the field. Ahead of
    // everything below because a comma is a printable character and every
    // branch after this one would let it through to the query.
    if (e.key === "," && e.ctrlKey && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      onOpenSettings();
      return;
    }
    // KB-6: the highlighted row's canonical text, and KB-15's one word to say
    // it happened. Bare `Ctrl+C` — with a selection in the query the field's
    // own copy is what the user is asking for, so this stands aside for it.
    if ((e.key === "c" || e.key === "C") && e.ctrlKey && !e.shiftKey && !e.altKey) {
      const input = e.currentTarget;
      if (input.selectionStart !== input.selectionEnd) return;
      const row = selectedRow(list);
      const text = row && !row.hint ? canonicalText(row) : null;
      if (!text) return;
      e.preventDefault();
      void copyText(text);
      return;
    }
    // PA-27's timer start, first statement. It arms only for keys that can
    // change the value, so ↑/↓/Tab/Esc leave no pending sample for the next
    // real keystroke's paint to close.
    perf.keystroke(e);

    // KB-7: with the preview open, Ctrl+arrows and Ctrl+Home/End scroll it.
    // Checked before the plain arrows below, and only while it is open, so the
    // list keeps every key it had.
    if (previewOpen && e.ctrlKey && onPreviewScroll) {
      const scroll =
        e.key === "ArrowUp"
          ? "up"
          : e.key === "ArrowDown"
            ? "down"
            : e.key === "Home"
              ? "start"
              : e.key === "End"
                ? "end"
                : null;
      if (scroll) {
        e.preventDefault();
        onPreviewScroll(scroll);
        return;
      }
    }
    // KB-9, the space bar rule: Space previews only when it cannot be part of
    // the query — the caret at the end of a query that is empty, already ends
    // in a space, or is exactly the highlighted row's name. Everywhere else it
    // types a space, which is what makes multi-word queries possible.
    //
    // With the preview already open, Space closes it (KB-7) whatever the query
    // says: the key that opened it is the key that closes it.
    if (e.key === " ") {
      if (previewOpen) {
        e.preventDefault();
        onPreviewChange?.(null);
        return;
      }
      const target = previewTargetFor(results[active]);
      const previews =
        !!onPreviewChange &&
        spacePreviews({
          query: editedQuery,
          caret: caretInEditedQuery(e.currentTarget.selectionStart),
          rowName: target ? target.name : null,
          always: quicklookSpaceAlways,
        });
      if (!previews || !target) return; // types a space, as it always did
      e.preventDefault();
      // Opening is a commitment like every other selection-committing key
      // (PA-34): the row under the panel must not be re-sorted away by a source
      // that lands a moment later.
      setList(freeze);
      onPreviewChange(target);
      return;
    }
    // Every one of these is a commitment: the list freezes and late arrivals
    // append below it from here on (PA-34, SI-74).
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (results.length === 0) return;
      e.preventDefault();
      setList((model) => moveSelection(model, e.key === "ArrowDown" ? 1 : -1));
      return;
    }
    if (e.key === "PageDown" || e.key === "PageUp") {
      if (results.length === 0) return;
      e.preventDefault();
      setList((model) => moveSelection(model, e.key === "PageDown" ? 5 : -5, { wrap: false }));
      return;
    }
    if (e.key === "Home" || e.key === "End") {
      // Text navigation wins unless the caret is already at that edge (KB-6).
      const input = e.currentTarget;
      const atEdge =
        e.key === "Home" ? input.selectionStart === 0 : input.selectionEnd === query.length;
      if (results.length === 0 || !atEdge) return;
      e.preventDefault();
      setList((model) => selectEdge(model, e.key === "Home" ? "first" : "last"));
      return;
    }
    // `Tab` opens the row's action menu (KB-6, T11's) and `→` expands a
    // collapsed list or a multi-window group. Both are commitments in PA-34's
    // list, so both freeze even when the thing they open is not built yet.
    if (e.key === "Tab") {
      if (results.length === 0) return;
      setList(freeze);
      // KB-6: the highlighted row's actions menu. It only opens when the row
      // has verbs to show — a hint row has none — and when it does not, Tab
      // still commits and moves focus as it always did, which is what AX-2's
      // cycle expects of it.
      const verbs = actionsFor(results[active]);
      if (verbs.length === 0) return;
      e.preventDefault();
      setMenu({ key: results[active].key, actions: verbs, active: 0 });
      return;
    }
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      if (results.length === 0) return;
      const collapsed = results[0]?.collapsedOf !== undefined;
      // SI-25: `→` also opens a collapsed multi-window group in place, and `←`
      // closes it. One key, one meaning — the same key SI-70 uses for the
      // whole-list collapse, which is why they are handled together.
      const group = results[active]?.window?.group;
      const groupable = group !== undefined && results[active]?.window?.groupSize !== undefined;
      // On any other row the arrows are text navigation, and stealing the caret
      // would be worse than not freezing. The caret at the end of the query is
      // the only place `→` can mean "expand".
      const atEnd = e.currentTarget.selectionEnd === query.length;
      if (!collapsed && !groupable && !atEnd) return;
      setList(freeze);
      if (e.key === "ArrowLeft") {
        if (!group) return;
        e.preventDefault();
        setExpandedGroups((open) => {
          const next = new Set(open);
          next.delete(group);
          return next;
        });
        return;
      }
      if (groupable && group) {
        e.preventDefault();
        setExpandedGroups((open) => new Set(open).add(group));
        return;
      }
      if (!collapsed) return;
      e.preventDefault();
      setExpandedFor(query);
      return;
    }
    if (e.key === "Enter") {
      // By key, not by index: `active` falls back to 0 when the selection has
      // no row, and launching row 0 because the cursor was nowhere is worse
      // than doing nothing.
      const result = selectedRow(list);
      if (!result) return;
      e.preventDefault();
      void activate(result, e);
      return;
    }
    // KB-10 layer 3: an open preview is peeled before the query is cleared, and
    // long before the overlay is hidden. Exactly one layer per press.
    if (e.key === "Escape" && previewOpen) {
      e.preventDefault();
      e.stopPropagation();
      onPreviewChange?.(null);
      return;
    }
    if (e.key === "Escape" && query) {
      // Add-mode Esc never reaches here: Overlay swallows it in the capture
      // phase, so cancelling works even when focus has left the bar. What is
      // left is the plain case — clear the text. Only an already-empty bar
      // falls through to App's window listener, which hides the overlay.
      e.stopPropagation();
      onQueryChange("");
    }
  };

  const open = results.length > 0;
  // KB-9's promise that the user is never guessing: the hint shows only while
  // the binding is actually live, which is exactly the condition Space tests.
  const spaceHint =
    !previewOpen &&
    !!onPreviewChange &&
    spacePreviews({
      query: editedQuery,
      caret: editedQuery.length,
      rowName: previewTargetFor(results[active])?.name ?? null,
      always: quicklookSpaceAlways,
    });
  // Rows that no longer exist must not keep a stale node alive for the
  // measurement below to target.
  rowRefs.current.length = results.length;

  // Measured rather than nested: the reticle has to travel from the field into
  // the dropdown, and the dropdown clips its own children (`overflow-hidden` is
  // what gives it rounded corners), so a bracket parented to a row would be cut
  // in half for the whole flight. Living in a layer above both and being handed
  // a box keeps the travel visible and costs one measurement per render.
  //
  // PA-27's timer stop: one rAF after the commit that rendered these rows.
  useLayoutEffect(() => perf.painted(), [results]);

  // No dependency array on purpose: the target's box also moves when something
  // above it changes — the add-mode banner appearing, a window resize, the
  // result list growing — and none of those are in a dependency list anyone
  // would keep correct. The equality check is what stops it looping.
  useLayoutEffect(() => {
    const layer = layerRef.current;
    const target = open ? rowRefs.current[active] : inputRef.current;
    if (!layer || !target) {
      setBox(null);
      return;
    }
    const l = layer.getBoundingClientRect();
    const t = target.getBoundingClientRect();
    const pad = open ? -ROW_INSET : FIELD_OUTSET;
    const next = {
      top: t.top - l.top - pad,
      left: t.left - l.left - pad,
      width: t.width + pad * 2,
      height: t.height + pad * 2,
    };
    setBox((prev) => (sameBox(prev, next) ? prev : next));
  });

  return (
    // `relative` anchors the dropdown to the card. What lifts the whole thing
    // above the Pinned and Recent cards is the section wrapper in Overlay: every
    // Card is its own stacking context (backdrop-filter does that), so a z-index
    // on the dropdown alone could never climb out of this one.
    //
    // No `title`: the placeholder below already says "Search apps, files and
    // tools…", so a "SEARCH" eyebrow above it was a duplicate — and a caps
    // heading over a panel is precisely what made the one thing the hotkey
    // exists to reach read as one of eight equal shelves.
    <Card padding="roomy" className="relative">
      {addMode && (
        <p
          style={{ fontSize: "var(--text-label)" }}
          className="mb-2 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-3 py-1.5 text-[var(--text-secondary)]"
        >
          Pick an app to pin it — press Esc to cancel.
        </p>
      )}
      {/* KB-14: present in the DOM before the mode changes, never inserted
          with its text — a live region created together with its content is
          not announced at all. The region stays; the *child* is keyed on the
          announcement, so deleting two rows in a row replaces a node rather
          than rewriting one with the same text, which is not a change and so
          is not announced. */}
      <span aria-live="polite" role="status" className="sr-only">
        <span key={announcement.id}>{announcement.text}</span>
      </span>
      <div data-lpart="field" className="flux-field relative">
      {/* Signal noir's search glyph: an octagon, the chamfer geometry every
          icon shares (DESIGN.md › Shapes). */}
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        data-lpart="field-icon"
        className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-[var(--text-secondary)]"
      >
        <path d="M8.5 3.5h5l4 4v5l-4 4h-5l-4-4v-5z" />
        <path d="m16 16 5 5" />
      </svg>
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        data-lpart="field-input"
        aria-label={
          addMode
            ? "Search for an app to pin"
            : clipMode
              ? "Search clipboard history"
              : "Search apps, files and tools"
        }
        aria-expanded={open}
        aria-autocomplete="list"
        aria-controls="flux-search-results"
        aria-activedescendant={open ? `flux-result-${active}` : undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder={
          addMode
            ? "Search for an app to pin…"
            : clipMode
              ? "Search what you have copied…"
              : "Search apps, files and tools…"
        }
        value={query}
        onChange={(e) => changeQuery(e.target.value)}
        onKeyDown={onKeyDown}
        // The type-in target is the reason the hotkey was pressed, so it is the
        // largest thing in the resting overlay — at 14px it tied with a filename
        // and lost the top of the scale to the `+` on the Add tile.
        // `leading-none` because an 18px line box in a 56px field would
        // otherwise sit the caret low; the field grew with the type.
        style={{ fontSize: "var(--text-input)" }}
        // The accent focus ring is gone from here and only from here: with the
        // reticle framing the field at rest, an accent ring drew a second
        // accent outline 4px inside the first, and once the dropdown opened it
        // stayed lit on the field the target had just left — two answers to
        // "what will Enter do". Focus stays visible as a neutral ring, which is
        // also the fallback if the reticle is ever not on screen.
        className="h-14 w-full rounded-xl border border-white/10 bg-black/25 pl-12 pr-60 leading-none text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus-visible:border-white/25 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/20"
      />
      {/* The field's own state, at its right edge: "type to search" while it is
          empty, and how many results are behind the dropdown once it is not.
          `aria-hidden` because the combobox already announces both. */}
      <span
        aria-hidden="true"
        style={{ fontSize: "var(--text-label)" }}
        className="pointer-events-none absolute right-4 top-1/2 flex -translate-y-1/2 items-center gap-2 text-[var(--text-tertiary)]"
      >
        {spaceHint && (
          <span data-flux-space-hint="">
            <kbd data-lpart="kbd" className="font-mono text-[var(--text-secondary)]">␣</kbd> preview
          </span>
        )}
        <span className="font-mono uppercase tracking-[0.08em]">
          {clipMode
            ? `${clipStatus?.items ?? 0} item${clipStatus?.items === 1 ? "" : "s"}`
            : query
              ? `${results.length} result${results.length === 1 ? "" : "s"}`
              : "Type to search"}
        </span>
        {/* The search field's trailing tag names what Enter will do to the
            highlighted row (DESIGN.md › Search field). */}
        {open && results[active] && !results[active].hint ? (
          <span data-flux-enter-tag="" data-lpart="tag" className="flux-tag" data-tone="hot">
            {`Enter · ${ENTER_VERB[results[active].kind]}`}
          </span>
        ) : (
          <span data-flux-status-dot="" className="h-1.5 w-1.5 rounded-full" style={{ background: "var(--nominal)" }} />
        )}
      </span>
      </div>

      {/* 05's wireframe (f): "Mode is announced by a chip in the field, not by
          a different-looking overlay — the same field, the same list, the same
          keys." It sits under the field rather than inside it because the
          field's left edge is the magnifier and its right edge is the readout,
          and squeezing a third element between them is what turns one
          instrument into a toolbar. `aria-hidden` — the input's label and the
          live region both already say which mode this is. */}
      {clipMode && (
        <div
          aria-hidden
          style={{ fontSize: "var(--text-label)" }}
          className="mt-2 flex flex-wrap items-center gap-2 text-[var(--text-tertiary)]"
        >
          {/* CL-20's coexistence line is Settings' and only Settings': the
              requirement scopes it to first enable, and a sentence about
              another app's clipboard on every showing of this one is noise
              where the user came to pick something. */}
          <span data-lpart="tag" className="flux-tag" data-tone="bone">
            Clipboard
          </span>
        </div>
      )}
      {/* SN-9's inline question, between the field and the results: the snippet
          the user picked is waiting on it, so it sits where their eyes already
          are rather than in a dialog over the top of everything. */}
      <FillPrompt pending={fill.pending} onSubmit={fill.submit} onCancel={fill.cancel} />

      {/* Fast and small: the dropdown appears and disappears as fast as the user
          types, so anything longer than a blink would lag behind the query it is
          answering. It exits rather than snapping out so a cleared box does not
          look like the results were yanked away. */}
      <AnimatePresence>
        {open && (
          <motion.ul
            initial={dropdown.initial}
            animate={dropdown.animate}
            exit={dropdown.exit}
            transition={dropdown.transition}
            id="flux-search-results"
            role="listbox"
            aria-label="Search results"
            data-lpart="results"
            // Opaque: this is a layer over the Pinned card, and at 95% the
            // card, the dim and the wallpaper all read through the result
            // names. `--popover` is the shared surface for anything that
            // floats above a panel.
            className="absolute left-4 right-4 top-full z-20 mt-1 overflow-hidden rounded-xl border border-white/10 bg-[var(--popover)] shadow-2xl"
          >
            {results.map((result, i) => (
              <li
                key={result.key}
                ref={(node) => {
                  rowRefs.current[i] = node;
                }}
                id={`flux-result-${i}`}
                role="option"
                aria-selected={i === active}
                data-lpart="result-row"
                className="group relative"
              >
                <button
                  type="button"
                  tabIndex={-1}
                  // AX-9: out of the tab order by design — focus never leaves
                  // the search field — so the sweep is told which key does this
                  // instead of Tab. Enter, on the highlighted row.
                  data-flux-key-equivalent="Enter"
                  data-lpart="result-main"
                  // Both lines truncate, and for two files deep in the same tree
                  // the truncated part is the only part that tells them apart.
                  title={result.title ?? result.name}
                  // AX-7: `"{name}, {kind}, {detail}"` plus the state suffixes
                  // that matter. Given explicitly rather than left to the text
                  // content, because the content is two visual lines and a
                  // badge — which reads as a run of words with no structure —
                  // and because "previewable" and "stale" are facts the row
                  // shows with dimming and a glyph rather than with words.
                  aria-label={accessibleName(result, previewTargetFor(result) !== null)}
                  // mousedown would blur the input before the click lands, and
                  // the bar losing focus mid-launch reads as the overlay
                  // glitching.
                  onMouseDown={(e) => e.preventDefault()}
                  // A hover sets the selection, which is a commitment: the list
                  // must not re-sort under a pointer that is already on a row.
                  onMouseEnter={() => setList((model) => selectKey(model, result.key))}
                  onClick={() => void pick(result)}
                  // The reticle answers "what will Enter open"; the fill here is
                  // only the at-a-glance echo of it, which is why it is quieter
                  // than the wash it replaces and why no accent tint is left in
                  // it at all. `--accent-soft` as the sole cue measured 1.26:1
                  // on the popover — grey on grey under the slate accent — and
                  // a white wash that had to carry the row on its own had to be
                  // loud enough to compete with the bracket above it.
                  // Dimmed rather than dropped when the target is gone (SI-75):
                  // removing it would shift every row below it under a cursor
                  // that is already sitting on one of them.
                  className={`flex w-full items-center gap-3 py-2 pr-3 text-left transition-colors ${
                    // SI-25: an expanded group's windows are indented under the
                    // row they came out of, so the hierarchy is visible without
                    // a second kind of row.
                    result.window?.indented ? "pl-8" : "pl-3"
                  } ${i === active ? "bg-white/6" : "hover:bg-white/5"} ${
                    result.stale ? "opacity-50" : ""
                  }`}
                >
                  {!result.hint && (
                    // The kind column (DESIGN.md › Result rows): accent on the
                    // selected row, cyan for a running window, seam otherwise.
                    <span
                      aria-hidden
                      data-flux-kind-tag=""
                      data-lpart="tag" className="flux-tag w-[84px] justify-center"
                      data-tone={i === active ? "hot" : result.kind === "window" ? "live" : undefined}
                    >
                      {KIND_TAG[result.kind]}
                    </span>
                  )}
                  <AppIcon name={result.name} icon={result.icon} size={28} glyph={result.glyph} lpart="result-icon" />
                  <span className="min-w-0 flex-1">
                    {/* An app or file name is a long title — arbitrary text,
                        truncating, and not ours — so it keeps Inter. */}
                    <span
                      style={{ fontSize: "var(--text-body)" }}
                      data-lpart="item-title" className="flux-title block truncate text-[var(--text-primary)]"
                    >
                      {result.name}
                    </span>
                    {/* The second line is ghost mono whatever it holds — a
                        folder, "Store app", "cmd.exe · Minimized" (DESIGN.md ›
                        Result rows). */}
                    <span
                      style={{ fontSize: "var(--text-label)" }}
                      className="block truncate font-mono text-[var(--text-tertiary)]"
                    >
                      {result.detail}
                    </span>
                  </span>
                  {/* The selected row names its key at its right edge
                      (DESIGN.md › Result rows). Ahead of the state badges so a
                      row's "Gone" still reads last. */}
                  {i === active && !result.hint && !addMode && (
                    <span aria-hidden data-flux-row-enter="" data-lpart="tag" className="flux-tag" data-tone="hot">
                      Enter
                    </span>
                  )}
                  {/* WS-26's preview slot. Only the selected row's window is
                      ever captured, so only the selected row can show one; T8's
                      Quick Look owns the full-size preview and this is the
                      glance that tells two windows of one app apart. */}
                  {i === active && selectedShot && (
                    <img
                      src={selectedShot}
                      alt=""
                      draggable={false}
                      className="h-9 w-16 shrink-0 rounded border border-white/10 bg-black/40 object-contain"
                    />
                  )}
                  {/* AX-10: dimming is a colour-only distinction, and this row
                      has to survive a greyscale render and a user who cannot
                      see the difference between 100% and 50% of the same grey.
                      The word is what carries it. `aria-hidden` because
                      `accessibleName` already ends the row with ", stale". */}
                  {result.stale && (
                    <span
                      aria-hidden
                      style={{ fontSize: "var(--text-badge)" }}
                      className="shrink-0 rounded border border-white/20 px-1.5 py-0.5 text-[var(--text-secondary)]"
                    >
                      Gone
                    </span>
                  )}
                  {result.clip && <ClipBadges clip={result.clip} />}
                  {result.window?.groupSize !== undefined && (
                    <span
                      aria-hidden
                      style={{ fontSize: "var(--text-label)" }}
                      className="shrink-0 text-[var(--text-tertiary)]"
                    >
                      →
                    </span>
                  )}
                  {addMode && (
                    <span
                      style={{ fontSize: "var(--text-label)" }}
                      className="text-[var(--accent-text)]"
                    >
                      Pin
                    </span>
                  )}
                </button>
                {/* QL-1's mouse affordance. Space is the keyboard's way in and
                    it is invisible to a pointer, so a previewable row carries an
                    eye that appears on hover and on focus. Absolutely positioned
                    beside the row rather than inside it: the row is a `<button>`,
                    and a button inside a button is not markup a browser keeps.
                    Out of the tab order like the row itself — focus stays in the
                    search field (QL-14). */}
                {onPreviewChange && previewTargetFor(result) && (
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label={`Preview ${result.name}`}
                    data-flux-preview-affordance=""
                    // AX-9: Space is this button's keyboard equivalent, under
                    // KB-9's condition — which is the same condition that shows
                    // the `␣ preview` hint in the field.
                    data-flux-key-equivalent="Space"
                    onMouseDown={(e) => e.preventDefault()}
                    // QL-1: the click moves the selection onto this row before
                    // it opens the panel. Pointing the panel here while the
                    // highlight sat elsewhere left the two disagreeing, and the
                    // follow-debounce above settled the argument sixty
                    // milliseconds later by snapping the panel back to the
                    // highlighted row. `selectKey` is the same commitment a
                    // hover makes (PA-34): the list freezes rather than
                    // re-sorting under the pointer.
                    onClick={() => {
                      setList((model) => selectKey(model, result.key));
                      onPreviewChange(previewTargetFor(result));
                    }}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-[var(--text-tertiary)] opacity-0 transition-opacity hover:bg-white/10 hover:text-[var(--text-primary)] focus:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100"
                  >
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 24 24"
                      width={16}
                      height={16}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={1.7}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z" />
                      <circle cx="12" cy="12" r="2.75" />
                    </svg>
                  </button>
                )}
              </li>
            ))}
            {/* SI-70: an exact name collapsed the list to one row, and this says
                so rather than leaving the other candidates unaccounted for. */}
            {results.length === 1 && (results[0].collapsedOf ?? 0) > 1 && (
              <li
                role="presentation"
                style={{ fontSize: "var(--text-label)" }}
                className="px-3 py-1.5 text-[var(--text-tertiary)]"
              >
                {`1 of ${results[0].collapsedOf} — press → for all`}
              </li>
            )}
            {/* CL-17's footer. `⌃↵` on a row with no text class is shown
                *disabled and explained* rather than dropped: CL-19 asks for the
                cell to say so, and a hint that vanishes as the selection moves
                reads as a footer that cannot make up its mind — the user is
                left to guess whether the key is gone or was never there. */}
            {clipMode && (
              <li
                role="presentation"
                style={{ fontSize: "var(--text-label)" }}
                className="flex flex-wrap gap-x-4 gap-y-1 border-t border-white/5 px-3 py-1.5 text-[var(--text-tertiary)]"
              >
                <span>↵ paste</span>
                {selectedRow(list)?.clip?.hasText === false ? (
                  <span data-flux-clip-plain-disabled="" className="opacity-50">
                    ⌃↵ no text to paste plain
                  </span>
                ) : (
                  <span>⌃↵ paste as text</span>
                )}
                <span>⇧↵ copy</span>
                <span>⌃P pin</span>
                <span>Del delete</span>
              </li>
            )}
          </motion.ul>
        )}
      </AnimatePresence>

      {/* The mode's states that are not a list. They take the dropdown's place
          rather than sitting beside it: there is exactly one thing to say at a
          time, and an empty list under an explanation reads as a list that
          failed to load. */}
      {clipMode && !open && (
        <div
          data-flux-clipboard-empty=""
          // KB-10 layer 4 again, for the presses that land in here: the consent
          // question takes focus when it opens, so Esc on it never reaches the
          // field's handler and would otherwise hide the whole overlay.
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.preventDefault();
            e.stopPropagation();
            leaveClipMode();
          }}
          className="absolute left-4 right-4 top-full z-20 mt-1 overflow-hidden rounded-xl border border-white/10 bg-[var(--popover)] px-4 py-3 shadow-2xl"
        >
          {captureOn === null ? (
            <p style={{ fontSize: "var(--text-label)" }} className="text-[var(--text-tertiary)]">
              Reading your clipboard history…
            </p>
          ) : !captureOn ? (
            // OB-7's question, asked here as well as in onboarding because a
            // user who reached the mode is a user asking for the feature —
            // and answering "Turn on" from the place you wanted it is the
            // whole difference between a prompt and an interruption. Neither
            // button is styled as the default; focus starts on "Turn on"
            // because that is what the explanation beside it is about.
            <div className="space-y-2">
              <p
                style={{ fontSize: "var(--text-body)" }}
                className="text-[var(--text-primary)]"
              >
                Keep a clipboard history?
              </p>
              <p
                style={{ fontSize: "var(--text-label)" }}
                className="text-[var(--text-secondary)]"
              >
                Flux would store what you copy on this machine, encrypted, and never send it
                anywhere. Password managers' opt-out markers are honoured. You can turn it off and
                wipe it in one click.
              </p>
              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  autoFocus
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    void clipboardSetCapture(true).then(readClipStatus, (e) =>
                      notify(
                        e instanceof Error && e.message
                          ? e.message
                          : "Clipboard history could not be turned on.",
                      ),
                    );
                  }}
                  style={{ fontSize: "var(--text-label)" }}
                  className="rounded-lg border border-white/15 px-3 py-1.5 text-[var(--text-primary)] transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
                >
                  Turn on clipboard history
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onQueryChange("")}
                  style={{ fontSize: "var(--text-label)" }}
                  className="rounded-lg border border-white/15 px-3 py-1.5 text-[var(--text-primary)] transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
                >
                  Not now
                </button>
              </div>
            </div>
          ) : clipQuery && clipQuery.length < CLIP_MIN_QUERY ? (
            // SI-15's keep-typing hint. One or two characters match almost
            // everything in a 2,000-entry history, which is strictly worse
            // than saying so.
            <p style={{ fontSize: "var(--text-label)" }} className="text-[var(--text-tertiary)]">
              Keep typing — clipboard search needs {CLIP_MIN_QUERY} characters.
            </p>
          ) : clipQuery ? (
            <p style={{ fontSize: "var(--text-label)" }} className="text-[var(--text-tertiary)]">
              Nothing in your clipboard history matches “{clipQuery}”.
            </p>
          ) : (
            <p style={{ fontSize: "var(--text-label)" }} className="text-[var(--text-tertiary)]">
              Nothing copied yet. What you copy from now on will appear here.
            </p>
          )}
        </div>
      )}

      {/* KB-11: bulk deletion is not the carve-out, so it confirms — and the
          dialog says pinned items go too, because they are the ones the user
          would be surprised to lose. */}
      <AnimatePresence>
        {confirmClear && (
          <ConfirmDialog
            message={`Delete all ${clipStatus?.items ?? 0} clipboard items? Pinned items are deleted too. This cannot be undone.`}
            confirmLabel="Delete everything"
            onConfirm={() => {
              setConfirmClear(false);
              void clipboardClear().then(
                () => {
                  setList((model) =>
                    removeRows(
                      model,
                      model.rows.filter((r) => r.clip).map((r) => r.key),
                    ),
                  );
                  setClipRevision((n) => n + 1);
                  readClipStatus();
                  announce("Clipboard history cleared.");
                },
                (e) =>
                  notify(
                    e instanceof Error && e.message
                      ? e.message
                      : "The clipboard history could not be cleared.",
                  ),
              );
            }}
            onCancel={() => setConfirmClear(false)}
          />
        )}
      </AnimatePresence>

      {/* KB-6's actions menu. Outside the list so it is not a child of a
          `listbox` — a `menu` nested inside one is a tree no screen reader can
          make sense of — and rendered only while the row it was opened for is
          still the row at that key, so a re-rank closes it rather than
          re-pointing it. */}
      <AnimatePresence>
        {menu && results.some((row) => row.key === menu.key) && (
          <RowActions
            key={menu.key}
            actions={menu.actions}
            active={menu.active}
            subject={results.find((row) => row.key === menu.key)?.name}
            onActive={(index) => setMenu((open) => (open ? { ...open, active: index } : open))}
            onRun={(action) => {
              setMenu(null);
              void action.run();
            }}
            onClose={closeMenu}
          />
        )}
      </AnimatePresence>

      {/* Above the dropdown (z-20) and inert: the bracket is decoration over a
          row whose state `aria-selected` and `aria-activedescendant` already
          announce, and a click must reach the row underneath it. */}
      <div ref={layerRef} aria-hidden className="pointer-events-none absolute inset-0 z-30">
        {box && (
          <Reticle
            box={box}
            arm={reticle.arm}
            transition={reducedMotion ? NO_TRAVEL : reticle.transition}
          />
        )}
      </div>
    </Card>
  );
}

export default SearchBar;
