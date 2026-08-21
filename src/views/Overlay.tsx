import { useCallback, useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { getVersion } from "@tauri-apps/api/app";

import ActiveApps from "../components/ActiveApps";
import PinnedGrid from "../components/PinnedGrid";
import QuickActions from "../components/QuickActions";
import RecentFiles from "../components/RecentFiles";
import SearchBar from "../components/SearchBar";
import SystemRings from "../components/SystemRings";
import ToolsGrid from "../components/ToolsGrid";
import WorkspaceBar from "../components/WorkspaceBar";
import useVisiblePoll from "../lib/useVisiblePoll";
import { useRefresh } from "../lib/RefreshProvider";
import { useMotion } from "../lib/MotionProvider";
import { MAX_PINS } from "../lib/limits";
import type { UseConfig } from "../lib/useConfig";
import {
  getActiveApps,
  getRecentFiles,
  getUsage,
  indexApps,
  type ActiveApp,
  type AppEntry,
  type FluxConfig,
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

/** How often the open-window list is re-read while the overlay is on screen. */
const ACTIVE_APPS_POLL_MS = 4000;

const RAIL = [
  // Simple inline glyphs: no icon dependency lands before Task 10 needs one.
  { key: "search", title: "Search", d: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm5.6 12.2L21 20.6" },
  { key: "pinned", title: "Pinned", d: "M4 4h7v7H4V4Zm9 0h7v7h-7V4ZM4 13h7v7H4v-7Zm9 0h7v7h-7v-7Z" },
  { key: "files", title: "Files", d: "M4 6a2 2 0 0 1 2-2h3l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6Z" },
  { key: "tools", title: "Tools", d: "M4 5h16M4 12h16M4 19h10" },
  { key: "settings", title: "Settings", d: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Zm0-5 1.5 2.6 3-.4.6 3 2.6 1.5-1.6 2.6 1.6 2.6-2.6 1.5-.6 3-3-.4L12 23l-1.5-2.6-3 .4-.6-3L4.3 16.3 5.9 13.7 4.3 11l2.6-1.5.6-3 3 .4L12 4Z" },
];

/** Left icon rail. Buttons are inert until Tasks 10-13 wire their targets. */
function IconRail({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { section } = useMotion();

  return (
    <motion.nav
      variants={section}
      aria-label="Sections"
      data-flux-surface=""
      // The rail reads the panel tokens for the same reason `Card` does: a
      // surface setting that visibly skipped the rail would look like a bug.
      className="flex w-14 flex-col items-center gap-2 rounded-2xl border py-3"
      style={{
        background: "var(--panel-bg)",
        borderColor: "var(--panel-border)",
        backdropFilter: "blur(var(--panel-blur))",
      }}
    >
      {RAIL.map((item) => (
        <button
          key={item.key}
          type="button"
          title={item.title}
          aria-label={item.title}
          onClick={item.key === "settings" ? onOpenSettings : undefined}
          // Tasks 10-13 copy this button: keep the focus-visible ring on every
          // control, it is the only keyboard affordance the overlay has.
          className="flex h-9 w-9 items-center justify-center rounded-lg text-white/45 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-[18px] w-[18px]"
          >
            <path d={item.d} />
          </svg>
        </button>
      ))}
    </motion.nav>
  );
}

function Footer({ version }: { version: string }) {
  const { section } = useMotion();

  return (
    <motion.footer
      variants={section}
      data-flux-surface=""
      className="flex items-center justify-between px-1 text-xs text-white/40"
    >
      <div className="flex items-center gap-4">
        <span className="flex items-center gap-2">
          <span
            className="h-2 w-2 rounded-full"
            style={{ background: "var(--accent)", boxShadow: "0 0 8px var(--accent-glow)" }}
          />
          Flux is active
          {version && <span className="text-white/25">v{version}</span>}
        </span>
        <span>
          Press{" "}
          <kbd className="rounded border border-white/15 bg-white/10 px-1.5 py-0.5 text-[10px] text-white/60">
            Esc
          </kbd>{" "}
          to close
        </span>
      </div>
      <span>
        Pro tip: press{" "}
        <kbd className="rounded border border-white/15 bg-white/10 px-1.5 py-0.5 text-[10px] text-white/60">
          Alt+1-9
        </kbd>{" "}
        to launch pinned items
      </span>
    </motion.footer>
  );
}

interface OverlayProps {
  config: FluxConfig;
  /** `useConfig().update`; owned by App so there is one write queue. */
  onUpdate: UseConfig["update"];
  onOpenSettings: () => void;
}

export function Overlay({ config, onUpdate, onOpenSettings }: OverlayProps) {
  const { section } = useMotion();
  const [version, setVersion] = useState("");
  const [apps, setApps] = useState<AppEntry[]>([]);
  // Whether each list has come back at all, as opposed to having come back
  // empty — the same distinction MissionControl draws for its window list. An
  // index in flight is not an index without your apps in it, and every consumer
  // below drew the wrong conclusion from the empty array: the pinned grid called
  // nine installed apps "missing" and the search bar offered the web instead of
  // Chrome, for the few hundred milliseconds the Start Menu scan takes.
  const [indexing, setIndexing] = useState(true);
  const [recents, setRecents] = useState<RecentFile[]>([]);
  const [recentsLoaded, setRecentsLoaded] = useState(false);
  const [usage, setUsage] = useState<Usage>({});
  const [activeApps, setActiveApps] = useState<ActiveApp[]>([]);
  const [query, setQuery] = useState("");
  const [addMode, setAddMode] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const refreshKey = useRefresh();

  useEffect(() => {
    // Outside a Tauri window (plain `npm run dev`) this rejects; the badge then
    // just omits the version rather than breaking the shell.
    getVersion().then(setVersion, () => setVersion(""));
  }, []);

  useEffect(() => {
    // Both lists are cheap to re-read and stale ones are worse than a blank
    // frame: a launcher that offers an app you uninstalled is a dead end.
    let live = true;
    setIndexing(true);
    setRecentsLoaded(false);
    // A rejected scan clears the flag too. The flag means "still waiting", and a
    // failed index is not waiting — leaving it set would mean a pin that really
    // did go missing was never allowed to say so.
    indexApps().then(
      (list) => {
        if (!live) return;
        setApps(list);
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
        setRecents(list);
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
      (history) => live && setUsage(history),
      (e) => console.error("flux: usage history failed", e),
    );
    return () => {
      live = false;
    };
  }, [refreshKey]);

  // Showing the overlay is a fresh invocation (App resets the view for the same
  // reason), so neither a stale query nor a half-finished add-mode survives it.
  useEffect(() => {
    setQuery("");
    setAddMode(false);
  }, [refreshKey]);

  const refreshActiveApps = useCallback(async () => {
    setActiveApps(await getActiveApps());
  }, []);

  const pollActiveApps = useCallback(async () => {
    try {
      await refreshActiveApps();
    } catch (e) {
      console.error("flux: active apps poll failed", e);
      throw e; // rethrown on purpose: stops the loop until the next showing
    }
  }, [refreshActiveApps]);

  useVisiblePoll(pollActiveApps, ACTIVE_APPS_POLL_MS);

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
   * propagation here keeps the overlay up.
   */
  useEffect(() => {
    if (!addMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setAddMode(false);
      setQuery("");
      searchInput.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [addMode]);

  const setPins = useCallback(
    (pins: string[]) => {
      void onUpdate({ pins });
    },
    [onUpdate],
  );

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

  return (
    // Each `motion.div` below is one entrance step. They are the shell's variant
    // children (App drives the shell), so the stagger there walks them in this
    // order — rail, search, pinned, recent, right column, bottom row, footer.
    // Section-level and no finer: a per-tile cascade across the pinned grid
    // would still be arriving half a second after the hotkey.
    //
    // These wrappers also own the stacking order the panels used to set on their
    // own Cards. Once a Card is inside a wrapper it can no longer out-stack a
    // *sibling's* wrapper, and an entrance that animates opacity makes each
    // wrapper a stacking context anyway, so z-index has to live out here.
    <div className="mx-auto flex h-full max-w-[1500px] flex-col gap-4 p-6">
      <div className="flex min-h-0 flex-1 gap-4">
        {/* Center column: rail on its left edge, then search / pinned / recent. */}
        <div className="flex min-w-0 flex-1 gap-3">
          <IconRail onOpenSettings={onOpenSettings} />

          <div className="flex min-w-0 flex-1 flex-col gap-4">
            {/* Above everything below it, so the results dropdown is never
                painted over by the Pinned or Recent card. */}
            <motion.div variants={section} className="relative z-30">
              <SearchBar
                apps={apps}
                recents={recents}
                usage={usage}
                indexing={indexing}
                query={query}
                onQueryChange={setQuery}
                addMode={addMode}
                onPin={pin}
                onOpenSettings={onOpenSettings}
                inputRef={searchInput}
              />
            </motion.div>

            {/* Above Recent for the same reason: the tile context menu opens
                downwards, over the card underneath. */}
            <motion.div variants={section} className="relative z-20 shrink-0">
              <PinnedGrid
                apps={apps}
                indexing={indexing}
                pins={config.pins}
                onPinsChange={setPins}
                addMode={addMode}
                onToggleAdd={toggleAdd}
              />
            </motion.div>

            <motion.div variants={section} className="flex min-h-0 flex-1 flex-col">
              <RecentFiles files={recents} loaded={recentsLoaded} />
            </motion.div>
          </div>
        </div>

        {/* Right column: tools and system stats. */}
        <motion.div
          variants={section}
          className="flex w-[clamp(280px,26vw,340px)] shrink-0 flex-col gap-4"
        >
          <ToolsGrid onOpenSettings={onOpenSettings} />
          <SystemRings />
        </motion.div>
      </div>

      {/* Bottom row. */}
      {/* minmax(0, …) rather than a bare fr: a grid track's default minimum is
          its content, so the active-apps strip — as wide as the number of open
          windows — would push the other two columns down to their icons. */}
      <motion.div
        variants={section}
        className="grid shrink-0 grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1.4fr)] gap-4"
      >
        <QuickActions />
        <WorkspaceBar
          workspaces={config.workspaces}
          apps={apps}
          activeApps={activeApps}
          onOpenSettings={onOpenSettings}
        />
        <ActiveApps
          apps={activeApps}
          onRefresh={() => {
            refreshActiveApps().catch((e) =>
              console.error("flux: active apps refresh failed", e),
            );
          }}
          onFocusSearch={() => searchInput.current?.focus()}
        />
      </motion.div>

      <Footer version={version} />
    </div>
  );
}

export default Overlay;
