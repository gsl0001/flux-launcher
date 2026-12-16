import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { motion } from "framer-motion";
import { getVersion } from "@tauri-apps/api/app";

import ClipboardNote from "../components/ClipboardNote";
import Card from "../components/Card";
import FluxMark from "../components/FluxMark";
import LiveWindows from "../components/LiveWindows";
import PinStrip, { usePinHotkeys } from "../components/PinStrip";
import QuickLook, { type PreviewScroll } from "../components/QuickLook";
import RecentFiles from "../components/RecentFiles";
import SearchBar from "../components/SearchBar";
import Sidebar from "../components/sidebar/Sidebar";
import SystemRings from "../components/SystemRings";
import WorkspaceBar from "../components/WorkspaceBar";
import { AllAppsView, FilesView, WorkspacesView } from "../components/WorkbenchTabs";
import useWindowList, { useMonitorCount } from "../lib/useWindowList";
import { resolveLayout } from "../lib/appearance";
import { useFocusTrap } from "../lib/a11y/focus";
import { useRefresh } from "../lib/RefreshProvider";
import { keepIfSame } from "../lib/keepIfSame";
import { launcherGrid, markRegions } from "../lib/regions";

/** Past the longest entrance (`cinematic`'s last beat lands by ~550ms). */
const REREAD_AFTER_ENTRANCE_MS = 600;
import { useMotion } from "../lib/MotionProvider";
import { MAX_PINS } from "../lib/limits";
import { CLIPBOARD_PREFIX } from "../lib/customCommands";
import type { PreviewTarget } from "../lib/preview";
import type { UseConfig } from "../lib/useConfig";
import {
  getRecentFiles,
  getUsage,
  indexApps,
  type AppEntry,
  type FluxConfig,
  type WindowInfo,
  type CustomCommand,
  type RecentFile,
  type Usage,
} from "../lib/commands";

/**
 * The overlay shell.
 *
 * The app index, the recent-file list and the open-window list are fetched here
 * rather than in the components that draw them, because each has two readers:
 * the search bar and the pinned grid both want the index (two copies would mean
 * two Start Menu scans per showing), and both the active-apps strip and the
 * workspace bar — which skips whatever is already up — want the window list.
 */

/** The workbench's sections. Settings is not one — it swaps the whole view. */
export type WorkbenchTab = "workbench" | "apps" | "workspaces" | "files";

const RAIL: Array<{ key: WorkbenchTab; title: string; d: string }> = [
  { key: "workbench", title: "Search", d: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm5.6 12.2L21 20.6" },
  { key: "apps", title: "All apps", d: "M4 4h7v7H4V4Zm9 0h7v7h-7V4ZM4 13h7v7H4v-7Zm9 0h7v7h-7v-7Z" },
  { key: "workspaces", title: "Workspaces", d: "M4 5h7v14H4V5Zm10 0h6v6h-6V5Zm0 9h6v5h-6v-5Z" },
  { key: "files", title: "Files", d: "M4 6a2 2 0 0 1 2-2h3l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6Z" },
];

const SETTINGS_GLYPH =
  "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Zm0-5 1.5 2.6 3-.4.6 3 2.6 1.5-1.6 2.6 1.6 2.6-2.6 1.5-.6 3-3-.4L12 23l-1.5-2.6-3 .4-.6-3L4.3 16.3 5.9 13.7 4.3 11l2.6-1.5.6-3 3 .4L12 4Z";

/** A lone field: the command sheet. */
const SHEET_GLYPH = "M3 9.5h18v5H3zM6.5 12h5";
/** Four panels: the workbench. */
const WORKBENCH_GLYPH = "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z";

/** Left icon rail: four tabs and, at the bottom, the layout switch and Settings. */
function IconRail({
  tab,
  onTabChange,
  onOpenSettings,
  onCompact,
}: {
  tab: WorkbenchTab;
  onTabChange: (next: WorkbenchTab) => void;
  onOpenSettings: () => void;
  /** Switches the overlay to the command sheet (ST-1's layout, otherwise
   *  only reachable deep in Settings › General). */
  onCompact: () => void;
}) {

  return (
    <motion.nav
      data-flux-beat={3}
      aria-label="Sections"
      data-flux-surface=""
      data-lpart="rail"
      data-region="nav"
      // The rail reads the panel tokens for the same reason `Card` does: a
      // surface setting that visibly skipped the rail would look like a bug.
      //
      // `self-start` because the rail has no bottom group: stretched to the
      // column it drew a ~970px bordered panel around five 36px buttons that
      // all sat in its top 224px, so three quarters of it was empty glass
      // asking to be read as a container for something.
      //
      // Hidden below the breakpoint because every vertical pixel there is spoken
      // for and these five buttons are inert; the one that is not — Settings —
      // is also in the footer and in search, so nothing becomes unreachable.
      // (The column's Settings tool does not count: the user can remove it.)
      className="flux-panel flux-panel-filter short:hidden flex w-12 shrink-0 flex-col items-center gap-1.5 self-start rounded-xl border py-2"
    >
      {/* The mark heads the rail, where the sheet's wordmark sits on the brand
          board (DESIGN.md › Layout). */}
      <span className="mb-1 flex h-8 w-8 items-center justify-center">
        <FluxMark size={24} />
      </span>
      {RAIL.map((item) => (
        <button
          key={item.key}
          type="button"
          title={item.title}
          aria-label={item.title}
          aria-pressed={tab === item.key}
          data-lpart="rail-button"
          onClick={() => onTabChange(item.key)}
          // Keep the focus-visible ring on every control: it is the only
          // keyboard affordance the overlay has.
          // The current section is a tonal step, not the accent: the accent is
          // spent on the one action (DESIGN.md › The Spent Neon Rule).
          className={`flex h-8 w-8 items-center justify-center rounded-lg transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] ${
            tab === item.key
              ? "bg-[var(--seam)] text-[var(--text-primary)]"
              : "text-[var(--text-tertiary)] hover:bg-white/10 hover:text-[var(--text-primary)]"
          }`}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            data-lpart="glyph"
            className="h-[18px] w-[18px]"
          >
            <path d={item.d} />
          </svg>
        </button>
      ))}
      <button
        type="button"
        title="Switch to command sheet"
        aria-label="Switch to command sheet"
        onClick={onCompact}
        data-lpart="rail-button"
        className="mt-1.5 flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-tertiary)] transition hover:bg-white/10 hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" data-lpart="glyph" className="h-[18px] w-[18px]">
          <path d={SHEET_GLYPH} />
        </svg>
      </button>
      <button
        type="button"
        title="Settings"
        aria-label="Settings"
        onClick={onOpenSettings}
        data-lpart="rail-button"
        className="mt-1.5 flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-tertiary)] transition hover:bg-white/10 hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          data-lpart="glyph"
          className="h-[18px] w-[18px]"
        >
          <path d={SETTINGS_GLYPH} />
        </svg>
      </button>
    </motion.nav>
  );
}

function Footer({ version, onOpenSettings }: { version: string; onOpenSettings: () => void }) {

  return (
    // Three permanent strings and a version number, all of which the user has
    // read before. At the same weight as live data they competed with it, so the
    // whole strip drops to the quietest tier the palette allows.
    //
    // The `kbd` chips lose their borders for the same reason: a bordered chip in
    // a row of prose is a button, and none of these are clickable. What says
    // "key" instead is the face — `Esc` and `Alt+1-9` are literally what you
    // press, so they are set in the data face, as is the version number.
    <motion.footer
      data-flux-beat={3}
      data-flux-surface=""
      data-lpart="footer"
      className="short:flex-col short:items-stretch short:gap-2 mt-auto flex items-center justify-between gap-4 text-[length:var(--text-label)] text-[color:var(--text-tertiary)]"
    >
      {/* Three chips on their own panels rather than one strip of loose prose:
          the status badge at one corner, the tip in the middle where it is
          actually read, and the dismissal at the other corner. */}
      <span data-lpart="chip" className="flux-panel flux-panel-filter border flex shrink-0 items-center gap-2.5 rounded-xl px-3 py-2">
        <FluxMark size={20} />
        <span data-lpart="wordmark" className="flux-display text-[13px] font-extrabold text-[var(--text-primary)]">Flux</span>
        <span className="h-2 w-2 rounded-full" style={{ background: "var(--nominal)" }} />
        <span className="text-[var(--text-secondary)]">Flux is active</span>
        {version && <span className="font-mono">v{version}</span>}
      </span>

      {/* The keyboard, as key chips (DESIGN.md › Tags and key chips). No emoji
          and no accent: the one accent on this screen is the selected row. */}
      <span data-lpart="chip" className="flux-panel flux-panel-filter border flex min-w-0 items-center gap-3 rounded-xl px-4 py-2">
        <span className="truncate">
          Press <kbd data-lpart="kbd" className="rounded bg-white/10 px-1.5 py-0.5">1-9</kbd> to launch pinned items
          instantly
        </span>
        <button
          type="button"
          onClick={onOpenSettings}
          className="ml-2 shrink-0 rounded-lg px-2 py-1 font-mono uppercase tracking-[0.12em] text-[var(--text-secondary)] transition hover:bg-white/10 hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
        >
          Settings
        </button>
      </span>

      <span data-lpart="chip" className="flux-panel flux-panel-filter border shrink-0 rounded-xl px-3 py-2">
        Press <kbd data-lpart="kbd" className="rounded bg-white/10 px-1.5 py-0.5">Esc</kbd> to close
      </span>
    </motion.footer>
  );
}

/**
 * The command sheet: one column, and the results in place of everything else.
 *
 * The other half of the layout setting — see `LAYOUTS` in `lib/appearance`. It
 * shares every panel the workbench uses (`SearchBar` owns its own dropdown, so
 * "results in place of everything else" needs no second result list) and drops
 * the surfaces that exist to be glanced at: pins, windows, workspaces, tools.
 * Alt+1-9 still launches a pin — the grid was the picture of that shortcut, not
 * the shortcut itself — and everything else is reachable by typing its name.
 *
 * Recent stays, capped and quiet, because a launcher with an empty body under
 * the field looks broken rather than minimal, and the last thing you opened is
 * the likeliest thing you want next.
 */
/**
 * Quick Look's state, owned here because the panel is a sibling of the search
 * card rather than a child of the dropdown (PS-14).
 *
 * An array of targets, not one: multi-select preview is a v1 non-goal (QL-13)
 * and the result list is single-select, so this is length 0 or 1 today — but
 * the shape the panel takes is the n-up shape, so adding multi-select later is
 * a change to what fills this array and to nothing else.
 *
 * The panel closes on every showing of the overlay: a preview left open from
 * last time would be the first thing on screen, of a file the user has since
 * stopped thinking about.
 */
function useQuickLook() {
  const [targets, setTargets] = useState<PreviewTarget[]>([]);
  const scrollRef = useRef<((cmd: PreviewScroll) => void) | null>(null);
  const refreshKey = useRefresh();
  // Functional, so an already-empty list is kept rather than replaced by a new
  // empty array, which would re-render the overlay on every showing.
  useEffect(() => setTargets((t) => (t.length === 0 ? t : [])), [refreshKey]);
  return {
    targets,
    scrollRef,
    open: targets.length > 0,
    change: useCallback((target: PreviewTarget | null) => setTargets(target ? [target] : []), []),
    scroll: useCallback((cmd: PreviewScroll) => scrollRef.current?.(cmd), []),
  };
}

function CommandSheet({
  apps,
  commands,
  recents,
  recentsLoaded,
  windows,
  monitors,
  usage,
  indexing,
  query,
  onQueryChange,
  addMode,
  onPin,
  pins,
  onOpenSettings,
  onWorkbench,
  searchInput,
  keepCommsDevice,
  sourceSwitches,
  quicklookSpaceAlways,
}: {
  /** Switches back to the workbench, the rail's layout switch in reverse. */
  onWorkbench: () => void;
  apps: AppEntry[];
  commands: CustomCommand[];
  recents: RecentFile[];
  recentsLoaded: boolean;
  /** The sheet drops the windows *strip*, not the windows: switch-don't-launch
   *  is the pool's, and typing a window's name is how the sheet reaches it. */
  windows: WindowInfo[];
  monitors: number;
  usage: Usage;
  indexing: boolean;
  query: string;
  onQueryChange: (next: string) => void;
  addMode: boolean;
  onPin: (path: string) => void;
  pins: string[];
  onOpenSettings: () => void;
  searchInput: RefObject<HTMLInputElement | null>;
  /** AU-3, on its way to the action source. */
  keepCommsDevice: boolean;
  /** `FluxConfig.sources` (ST-4 §4.2), on its way to the pool. */
  sourceSwitches: Record<string, boolean>;
  /** `quicklook_space_always` (QL-1). */
  quicklookSpaceAlways: boolean;
}) {
  const preview = useQuickLook();

  return (
    // Centred rather than top-anchored: with one column and no shelves there is
    // nothing below to hold the composition down, and a 620px sheet pinned to
    // the top of a 4K screen reads as a dialog that failed to position itself.
    //
    // `min-h-full` + `justify-center` on a wrapper, never auto margins on the
    // sheet itself: the wrapper grows past the viewport when the content does,
    // which leaves centring no free space to spend, so a tall sheet top-aligns
    // and scrolls instead of hiding its head above scrollTop 0.
    <div className="flex min-h-full w-full flex-col items-center justify-center">
      <div data-layout="sheet" className="w-full max-w-[620px]">
        {/* OB-8 is owed by the act of turning capture on and is paid on the next
            showing, "in either overlay layout" — so it is here as well as in the
            workbench. Above the field, because it is the first thing the user is
            meant to see. */}
        <ClipboardNote region="note" />
        <motion.div data-flux-beat={0} data-region="search" className="relative z-30">
          <SearchBar
            apps={apps}
            commands={commands}
            recents={recents}
            windows={windows}
            monitors={monitors}
            usage={usage}
            indexing={indexing}
            query={query}
            onQueryChange={onQueryChange}
            addMode={addMode}
            onPin={onPin}
            onOpenSettings={onOpenSettings}
            inputRef={searchInput}
            keepCommsDevice={keepCommsDevice}
            sourceSwitches={sourceSwitches}
            previewOpen={preview.open}
            onPreviewChange={preview.change}
            onPreviewScroll={preview.scroll}
            quicklookSpaceAlways={quicklookSpaceAlways}
          />
        </motion.div>

        {/* PS-14: one column has no room beside the results, so the sheet's
            preview is the full-width layer under the field rather than a side
            panel. `Esc` returns to the results either way (KB-10). */}
        {preview.open && (
          <motion.div
            data-flux-beat={1}
            data-region="preview"
            className="flex max-h-[min(46vh,520px)] min-h-0 flex-col"
          >
            <QuickLook targets={preview.targets} scrollRef={preview.scrollRef} />
          </motion.div>
        )}

        {/* The picture of the Alt+1-9 shortcut the chrome strip below promises.
            The sheet shipped without it, which left the footer naming a shortcut
            nothing on screen showed. Beat 1 — the slot the workbench gives its
            pins. Launch-only: managing pins stays a workbench/Settings job. */}
        <motion.div data-flux-beat={1} data-region="pins" className="relative z-20 shrink-0">
          <PinStrip apps={apps} indexing={indexing} pins={pins} />
        </motion.div>

        <motion.div
          data-flux-beat={2}
          data-region="recent"
          className="flex max-h-[min(38vh,420px)] min-h-0 flex-col"
        >
          <RecentFiles files={recents} apps={apps} usage={usage} loaded={recentsLoaded} />
        </motion.div>

        {/* The sheet's whole chrome: what to press, and what the machine is
            doing. Both at the quietest tier the palette allows — this strip is
            the price of dropping the panels, not a replacement for them. */}
        <motion.div
          data-flux-beat={3}
          data-flux-surface=""
          data-region="status"
          data-lpart="strip"
          className="short:flex-col short:items-start short:gap-1 flex shrink-0 items-center justify-between gap-4 px-1 text-[length:var(--text-label)] text-[color:var(--text-tertiary)]"
        >
          <div className="flex items-center gap-4">
            <span>
              <kbd data-lpart="kbd" className="font-mono text-[var(--text-secondary)]">Alt+1-9</kbd> pinned
            </span>
            <span>
              <kbd data-lpart="kbd" className="font-mono text-[var(--text-secondary)]">Esc</kbd> close
            </span>
            <button
              type="button"
              onClick={onWorkbench}
              title="Switch to the workbench layout"
              className="flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[var(--text-secondary)] transition hover:bg-white/10 hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true" className="h-3.5 w-3.5">
                <path d={WORKBENCH_GLYPH} />
              </svg>
              Workbench
            </button>
          </div>
          <SystemRings />
        </motion.div>
      </div>
    </div>
  );
}

interface OverlayProps {
  config: FluxConfig;
  /** `useConfig().update`; owned by App so there is one write queue. */
  onUpdate: UseConfig["update"];
  onOpenSettings: () => void;
  /**
   * What the field starts each showing with. `"//"` is CL-15's clipboard
   * hotkey landing straight in the mode; everything else opens empty.
   *
   * A prop rather than state Overlay derives, because the view is App's: a
   * showing is a fresh invocation and the query it starts from belongs to
   * whatever asked for that showing.
   */
  initialQuery?: string;
  /** The user theme's stylesheet, which App renders outside the layout grid. */
  themeCss?: string;
}

export function Overlay({ config, onUpdate, onOpenSettings, initialQuery = "", themeCss }: OverlayProps) {
  const { section } = useMotion();
  const [version, setVersion] = useState("");
  const [apps, setApps] = useState<AppEntry[]>([]);
  // Whether each list has come back at all, as opposed to having come back
  // empty. An index in flight is not an index without your apps in it, and every consumer
  // below drew the wrong conclusion from the empty array: the pinned grid called
  // nine installed apps "missing" and the search bar offered the web instead of
  // Chrome, for the few hundred milliseconds the Start Menu scan takes.
  const [indexing, setIndexing] = useState(true);
  const [recents, setRecents] = useState<RecentFile[]>([]);
  const [recentsLoaded, setRecentsLoaded] = useState(false);
  const [usage, setUsage] = useState<Usage>({});
  const [query, setQuery] = useState(initialQuery);
  const [addMode, setAddMode] = useState(false);
  const [tab, setTab] = useState<WorkbenchTab>("workbench");
  const preview = useQuickLook();
  const searchInput = useRef<HTMLInputElement>(null);
  const refreshKey = useRefresh();
  /** AX-2's container: everything the overlay draws is inside it, so "inside
   *  this element" and "inside the overlay" are the same question. */
  const shell = useRef<HTMLDivElement>(null);
  useFocusTrap(shell);

  /**
   * AX-1: focus is in the search field the moment the overlay appears.
   *
   * A layout effect rather than an ordinary one, so it runs in the same commit
   * that paints the showing rather than a frame later — a field that takes
   * focus after the first frame drops whatever was typed into that frame, which
   * on a hotkey-driven launcher is the first character of most queries.
   *
   * Keyed on the showing (`refreshKey`), not on mount: the window is hidden and
   * shown rather than created and destroyed, so mount happens once and showings
   * happen all day.
   */
  useLayoutEffect(() => {
    searchInput.current?.focus();
  }, [refreshKey]);

  useEffect(() => {
    // Outside a Tauri window (plain `npm run dev`) this rejects; the badge then
    // just omits the version rather than breaking the shell.
    getVersion().then(setVersion, () => setVersion(""));
  }, []);

  useEffect(() => {
    // Both lists are cheap to re-read and stale ones are worse than a blank
    // frame: a launcher that offers an app you uninstalled is a dead end.
    let live = true;
    // Only the first showing waits with empty lists. After that the last
    // showing's lists stay up while the re-read runs, and a re-read that comes
    // back the same keeps them (`keepIfSame`): flipping these flags and
    // swapping in identical arrays re-rendered the overlay four or five times
    // in the middle of its entrance.
    setIndexing((was) => was || apps.length === 0);
    // The re-read waits for the entrance to finish on every showing but the
    // first. The entrance is animated on the main thread, and the lists
    // landing mid-fade — each a render of the whole overlay — stalled it for a
    // frame or two, measured on the running app. The last showing's lists are
    // on screen meanwhile, so nothing waits on this but the refresh itself.
    const reread = () => {
      // A rejected scan clears the flag too. The flag means "still waiting", and a
      // failed index is not waiting — leaving it set would mean a pin that really
      // did go missing was never allowed to say so.
      indexApps().then(
        (list) => {
          if (!live) return;
          setApps(keepIfSame(list));
          setIndexing(false);
        },
        (e) => {
          console.error("flux: app index failed", e);
          if (live) setIndexing(false);
        },
      );
      getRecentFiles().then(
        (list) => {
          if (!live) return;
          setRecents(keepIfSame(list));
          setRecentsLoaded(true);
        },
        (e) => {
          console.error("flux: recent files failed", e);
          if (live) setRecentsLoaded(true);
        },
      );
      // Re-read per showing so a launch from the last showing already counts.
      // Failing leaves `{}`, which ranks by match score alone — the old order.
      getUsage().then(
        (history) => live && setUsage(keepIfSame(history)),
        (e) => console.error("flux: usage history failed", e),
      );
    };
    const later = apps.length === 0 ? (reread(), undefined) : setTimeout(reread, REREAD_AFTER_ENTRANCE_MS);
    return () => {
      live = false;
      clearTimeout(later);
    };
  }, [refreshKey]);

  // Showing the overlay is a fresh invocation (App resets the view for the same
  // reason), so neither a stale query, a half-finished add-mode nor a tab left
  // open last time survives it.
  //
  // Not on mount: state already starts there, and the search bar's mount effect
  // (a child's, so it runs first) has just replayed PA-32's preboot buffer into
  // the query — a reset here wiped what was typed before React was up. Keyed so
  // StrictMode's second run of the same showing does not reset either.
  const resetFor = useRef<string | null>(null);
  useEffect(() => {
    const key = `${refreshKey}|${initialQuery}`;
    const mounting = resetFor.current === null;
    if (resetFor.current === key) return;
    resetFor.current = key;
    if (mounting) return;
    // Not blindly "": CL-15's clipboard hotkey asks for a showing that starts
    // in the mode, and that request arrives as `initialQuery` before this
    // effect runs. A showing nobody named still lands on an empty field.
    setQuery(initialQuery);
    setAddMode(false);
    setTab("workbench");
  }, [refreshKey, initialQuery]);

  /**
   * CL-21: what the Clipboard tiles now do — put the mode's prefix in the
   * field and let the search bar be the clipboard view.
   *
   * The field is focused as well as filled, because a tile the user clicked
   * with a pointer leaves the caret nowhere, and a clipboard view you cannot
   * type a query into is half a feature.
   */
  const openClipboard = useCallback(() => {
    setQuery(CLIPBOARD_PREFIX);
    setTab("workbench");
    searchInput.current?.focus();
  }, []);

  // Armed here, above the tab switch, so Alt+1-9 works whichever tab is open —
  // the strip that pictures the shortcut only renders on the search tab.
  usePinHotkeys(config.pins, apps, indexing);

  // WS-21: the window store's `flux:windows-changed` event, not a poll. The
  // 4 s sweep this replaces walked every top-level window on a clock whether or
  // not anything had changed, was up to four seconds stale, and could not
  // produce `last_focused_at` at all.
  const { windows: activeApps, refresh: refreshActiveApps } = useWindowList();
  // SI-32: the `Display 2` badge is drawn only on a multi-monitor desk.
  const monitors = useMonitorCount();

  const toggleAdd = useCallback(() => {
    setAddMode((on) => !on);
    setQuery("");
    searchInput.current?.focus();
  }, []);

  /**
   * Esc leaves add-mode from anywhere, not just from the search bar.
   *
   * The banner promises "press Esc to cancel", so handling this only on the
   * input would break that promise the moment focus moved to a tile — Esc
   * would reach App's window listener and hide the whole overlay instead.
   * Capture phase runs before that bubble-phase listener, so stopping
   * propagation here keeps the overlay up. A press inside an editing column
   * (`data-flux-esc-layer`) is the column's, and a press this does take is
   * stopped for the column's own window listener too, so one Esc never ends
   * both, whichever listener was registered first.
   */
  useEffect(() => {
    if (!addMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if ((e.target as Element | null)?.closest?.("[data-flux-esc-layer]")) return;
      e.stopPropagation();
      e.stopImmediatePropagation();
      setAddMode(false);
      setQuery("");
      searchInput.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [addMode]);

  const pin = useCallback(
    (path: string) => {
      setAddMode(false);
      setQuery("");
      searchInput.current?.focus();
      // Re-pinning would put the same app in two slots and shift every digit
      // shortcut after it, so a duplicate is a no-op rather than an append.
      if (config.pins.includes(path)) return;
      // A tenth pin would have no Alt shortcut; the grid says so instead.
      if (config.pins.length >= MAX_PINS) return;
      void onUpdate({ pins: [...config.pins, path] });
    },
    [config.pins, onUpdate],
  );

  const layout = resolveLayout(config.layout);

  // Theme contract: mark regions the theme's template leaves out (see
  // regions.ts). Again whenever the grid's content changes, and whenever the
  // theme does: a theme changes the template without touching the DOM, and
  // the user theme's <style> sits outside the grid, so `themeCss` is how a
  // change to it gets here. And on resize: a template set inside a media query
  // changes with the window and nothing else.
  useLayoutEffect(() => {
    const root = shell.current;
    if (!root) return;
    const mark = () => {
      const grid = launcherGrid(root);
      if (grid) markRegions(grid);
    };
    mark();
    const watch = new MutationObserver(mark);
    watch.observe(root, { childList: true, subtree: true });
    window.addEventListener("resize", mark);
    return () => {
      watch.disconnect();
      window.removeEventListener("resize", mark);
    };
  }, [layout, tab, preview.open, config.surface, config.widget_theme, config.launcher_follows_widgets, themeCss]);

  if (layout === "sheet") {
    return (
      // The same scroll shell as the workbench below, and for the same reason:
      // `body` has `overflow: hidden`, so without it a viewport too short for
      // the content cuts the bottom off instead of scrolling.
      <div ref={shell} className="h-full overflow-y-auto p-6">
        <CommandSheet
          apps={apps}
          commands={config.commands ?? []}
          recents={recents}
          recentsLoaded={recentsLoaded}
          windows={activeApps}
          monitors={monitors}
          usage={usage}
          indexing={indexing}
          query={query}
          onQueryChange={setQuery}
          addMode={addMode}
          onPin={pin}
          pins={config.pins}
          onOpenSettings={onOpenSettings}
          onWorkbench={() => void onUpdate({ layout: "workbench" })}
          searchInput={searchInput}
          keepCommsDevice={config.audio_keep_comms_device}
          sourceSwitches={config.sources}
          quicklookSpaceAlways={config.quicklook_space_always}
        />
      </div>
    );
  }

  return (
    // Each `motion.div` below is one entrance step, and each declares *which*
    // beat it arrives on rather than inheriting one from DOM order. The old
    // `staggerChildren` ordered by registration, so every showing led with the
    // icon rail — five buttons this file's own comment calls inert — and brought
    // the autofocused search field in second. See `SECTION_BEATS`: search 0,
    // pinned and the right column 1, recent and the bottom row 2, chrome 3.
    // Section-level and no finer: a per-tile cascade across the pinned grid
    // would still be arriving half a second after the hotkey.
    //
    // These wrappers also own the stacking order the panels used to set on their
    // own Cards. Once a Card is inside a wrapper it can no longer out-stack a
    // *sibling's* wrapper, and an entrance that animates opacity makes each
    // wrapper a stacking context anyway, so z-index has to live out here.
    //
    // `overflow-y-auto` with `min-h-0` is the whole of finding 1: `body` has
    // `overflow: hidden` and every shell was `h-full`, so a viewport too short
    // for the content did not scroll — it silently cut the bottom row and the
    // footer off the screen. A squeeze now scrolls.
    // The island is top-anchored and the footer takes the slack (`mt-auto`
    // below), rather than the whole stack being centred: centring inside a
    // scroll container puts the overflow above scrollTop 0 where it cannot be
    // reached, and that is precisely the short-viewport case this shell now has
    // to survive. `mt-auto` degrades correctly on its own — it resolves to zero
    // the moment there is no free space, so on the laptop the footer simply
    // follows the bottom row into the scroll.
    <div
      ref={shell}
      className="mx-auto flex h-full min-h-0 w-full max-w-[1280px] flex-col gap-3 overflow-y-auto p-4"
    >
      <ClipboardNote />
      {/* The island is the Workbench's layout grid, and its direct children
          are the regions. Flux's template (launcher-parts.css) places them; a
          short screen stacks them (guard.css). */}
      {/* `shrink-0` is load-bearing, not decoration. Without it this row is the
          one shrinkable item in the scroll container, so a viewport too short
          for the content squashed the row's *box* to nothing while its children
          kept their heights and drew straight over the bottom row and the
          footer — the same truncation finding 1 is about, wearing a different
          hat. Fixed, the squeeze goes to the scrollbar instead. */}
      {/* `shrink-0`, content-sized: stretching the island to the viewport put
          the leftover space *inside* the cards — a Recent card of five rows and
          a tail of empty glass. The island is exactly as tall as what it shows;
          the dim owns the rest of the screen, which is what a HUD looks like. */}
      <div
        data-layout="workbench"
        data-tab={tab}
        data-preview={preview.open ? "open" : undefined}
        className="flux-sheet min-h-0 shrink-0 p-2"
      >
        <IconRail
          tab={tab}
          onTabChange={setTab}
          onOpenSettings={onOpenSettings}
          onCompact={() => void onUpdate({ layout: "sheet" })}
        />

        {tab === "apps" && (
          <motion.div variants={section} initial="hidden" animate="show" custom={0} data-region="main" className="flex h-[78vh] min-h-0 min-w-0 flex-col">
            <AllAppsView apps={apps} indexing={indexing} />
          </motion.div>
        )}
        {tab === "workspaces" && (
          <motion.div variants={section} initial="hidden" animate="show" custom={0} data-region="main" className="flex h-[78vh] min-h-0 min-w-0 flex-col">
            <WorkspacesView
              workspaces={config.workspaces}
              apps={apps}
              activeApps={activeApps}
              onOpenSettings={onOpenSettings}
            />
          </motion.div>
        )}
        {tab === "files" && (
          <motion.div variants={section} initial="hidden" animate="show" custom={0} data-region="main" className="flex h-[78vh] min-h-0 min-w-0 flex-col">
            <FilesView recents={recents} loaded={recentsLoaded} />
          </motion.div>
        )}

        {/* Every Workbench region below declares its own initial/animate: the
            tab switch remounts them long after the root's entrance controls
            fired, and a variants-only child mounted then stays parked on
            "hidden" — the whole tab renders invisible. */}
        {tab === "workbench" && (
          <>
            <motion.div variants={section} initial="hidden" animate="show" custom={0} data-region="search" className="relative z-30">
              <SearchBar
                apps={apps}
                commands={config.commands ?? []}
                recents={recents}
                windows={activeApps}
                monitors={monitors}
                usage={usage}
                indexing={indexing}
                query={query}
                onQueryChange={setQuery}
                addMode={addMode}
                onPin={pin}
                onOpenSettings={onOpenSettings}
                inputRef={searchInput}
                keepCommsDevice={config.audio_keep_comms_device}
                sourceSwitches={config.sources}
                previewOpen={preview.open}
                onPreviewChange={preview.change}
                onPreviewScroll={preview.scroll}
                quicklookSpaceAlways={config.quicklook_space_always}
              />
            </motion.div>

            {/* Pins and workspaces directly under the search box: the two
                one-press launchers, side by side, compact. Managing pins moved
                to Settings with the compact strip; the + here only opens
                add-mode, and it stays on screen when the strip is empty —
                hiding it would trap an empty state with no way back. The two
                regions stretch to one height (launcher-parts.css), so the card
                fills its region. */}
            <motion.div
              variants={section}
              initial="hidden"
              animate="show"
              custom={1}
              data-region="pinned"
              className="relative z-20"
            >
              <Card
                title="Pinned"
                tone="quiet"
                className="h-full"
                action={
                  <button
                    type="button"
                    onClick={toggleAdd}
                    aria-pressed={addMode}
                    style={{ fontSize: "var(--text-label)" }}
                    className="rounded px-1 font-mono uppercase tracking-[0.12em] text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
                  >
                    {addMode ? "Cancel" : "+ Add"}
                  </button>
                }
              >
                {config.pins.length === 0 ? (
                  <p
                    style={{ fontSize: "var(--text-label)" }}
                    className="text-[var(--text-secondary)]"
                  >
                    Nothing pinned. Press + Add and pick an app.
                  </p>
                ) : (
                  <PinStrip
                    apps={apps}
                    indexing={indexing}
                    pins={config.pins}
                    armHotkeys={false}
                    align="start"
                  />
                )}
              </Card>
            </motion.div>
            <motion.div
              variants={section}
              initial="hidden"
              animate="show"
              custom={1}
              data-region="workspaces"
              className="relative z-20"
            >
              <WorkspaceBar
                workspaces={config.workspaces}
                apps={apps}
                activeApps={activeApps}
                onOpenSettings={onOpenSettings}
              />
            </motion.div>

            {/* Natural height with a ceiling, not `flex-1`: the card is as
                tall as its five rows, and only "View all" meets the cap and
                scrolls inside itself. Stretching put the column's slack inside
                this card as empty glass. */}
            <motion.div
              variants={section}
              initial="hidden"
              animate="show"
              custom={2}
              data-region="recent"
              className="flex max-h-[420px] min-h-0 shrink-0 flex-col"
            >
              <RecentFiles files={recents} apps={apps} usage={usage} loaded={recentsLoaded} />
            </motion.div>

            {/* The strip of live windows closes the column: what is open right
                now, as pictures rather than a list. */}
            <motion.div variants={section} initial="hidden" animate="show" custom={2} data-region="windows">
              <LiveWindows
                windows={activeApps}
                live={config.live_window_previews}
                onRefresh={() => {
                  refreshActiveApps().catch((e) =>
                    console.error("flux: active apps refresh failed", e),
                  );
                }}
              />
            </motion.div>
          </>
        )}

        {/* PS-14: the preview sits to the right of the result list at
            ≥ 1100 px and covers the results below that, where there is no
            room for two columns. It never opens a second OS window, and it
            never takes focus — the search field keeps it (QL-14). */}
        {preview.open && (
          <div
            data-region="preview"
            className="relative flex h-[78vh] min-h-0 flex-col max-[1099px]:absolute max-[1099px]:inset-0 max-[1099px]:z-40 max-[1099px]:w-auto"
          >
            <QuickLook targets={preview.targets} scrollRef={preview.scrollRef} />
          </div>
        )}

        {/* Right column: the user's Control Center — tools, readings, actions
            and toggles as modules they arrange themselves (Edit). Full width
            on a short screen, where the grid goes to eight columns. */}
        <motion.div data-flux-beat={1} data-region="tools" className="flex flex-col gap-3">
          <Sidebar
            config={config}
            onUpdate={onUpdate}
            onOpenSettings={onOpenSettings}
            onOpenClipboard={openClipboard}
          />
        </motion.div>
      </div>

      <Footer version={version} onOpenSettings={onOpenSettings} />
    </div>
  );
}

export default Overlay;
