import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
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
import { resolveLayout } from "../lib/appearance";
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
      custom={3}
      aria-label="Sections"
      data-flux-surface=""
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
      // is also in the Tools card and in search, so nothing becomes unreachable.
      className="short:hidden flex w-14 shrink-0 flex-col items-center gap-2 self-start rounded-2xl border py-3"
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
          className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-tertiary)] transition hover:bg-white/10 hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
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

function Footer({ version, onOpenSettings }: { version: string; onOpenSettings: () => void }) {
  const { section } = useMotion();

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
      variants={section}
      custom={3}
      data-flux-surface=""
      className="short:flex-col short:items-stretch short:gap-2 mt-auto flex items-center justify-between gap-4 text-[length:var(--text-label)] text-[color:var(--text-tertiary)]"
    >
      {/* Three chips on their own panels rather than one strip of loose prose:
          the status badge at one corner, the tip in the middle where it is
          actually read, and the dismissal at the other corner. */}
      <span className="flex shrink-0 items-center gap-2.5 rounded-xl px-3 py-2" style={CHIP}>
        <span
          aria-hidden="true"
          className="flex h-6 w-6 items-center justify-center rounded-lg font-semibold"
          style={{ background: "var(--accent-soft)", color: "var(--accent-text)" }}
        >
          F
        </span>
        <span className="h-2 w-2 rounded-full" style={{ background: "var(--nominal)" }} />
        <span className="text-[var(--text-secondary)]">Flux is active</span>
        {version && <span>v{version}</span>}
      </span>

      <span className="flex min-w-0 items-center gap-3 rounded-xl px-4 py-2" style={CHIP}>
        <span aria-hidden="true" style={{ color: "var(--accent-text)" }}>
          ⚡
        </span>
        <span className="truncate">
          <span className="font-semibold" style={{ color: "var(--accent-text)" }}>
            Pro Tip:
          </span>{" "}
          Press <kbd className="rounded bg-white/10 px-1.5 py-0.5">1-9</kbd> to launch pinned items
          instantly
        </span>
        <button
          type="button"
          onClick={onOpenSettings}
          className="ml-2 shrink-0 rounded-lg px-2 py-1 text-[var(--text-secondary)] transition hover:bg-white/10 hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          Settings
        </button>
      </span>

      <span className="shrink-0 rounded-xl px-3 py-2" style={CHIP}>
        Press <kbd className="rounded bg-white/10 px-1.5 py-0.5">Esc</kbd> to close
      </span>
    </motion.footer>
  );
}

/** The footer chips share the panel recipe without being `Card`s: they carry
 *  no heading, no padding scale and no click-away contract. */
const CHIP = {
  background: "var(--panel-bg)",
  border: "1px solid var(--panel-border)",
  backdropFilter: "blur(var(--panel-blur))",
} as const;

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
function CommandSheet({
  apps,
  commands,
  recents,
  recentsLoaded,
  usage,
  indexing,
  query,
  onQueryChange,
  addMode,
  onPin,
  pins,
  onPinsChange,
  onToggleAdd,
  onOpenSettings,
  searchInput,
}: {
  apps: AppEntry[];
  commands: CustomCommand[];
  recents: RecentFile[];
  recentsLoaded: boolean;
  usage: Usage;
  indexing: boolean;
  query: string;
  onQueryChange: (next: string) => void;
  addMode: boolean;
  onPin: (path: string) => void;
  pins: string[];
  onPinsChange: (pins: string[]) => void;
  onToggleAdd: () => void;
  onOpenSettings: () => void;
  searchInput: RefObject<HTMLInputElement | null>;
}) {
  const { section } = useMotion();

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
      <div className="flex w-full max-w-[620px] flex-col gap-3">
      <motion.div variants={section} custom={0} className="relative z-30">
        <SearchBar
          apps={apps}
          commands={commands}
          recents={recents}
          usage={usage}
          indexing={indexing}
          query={query}
          onQueryChange={onQueryChange}
          addMode={addMode}
          onPin={onPin}
          onOpenSettings={onOpenSettings}
          inputRef={searchInput}
        />
      </motion.div>

      {/* The picture of the Alt+1-9 shortcut the chrome strip below promises.
          The sheet shipped without it, which left the footer naming a shortcut
          nothing on screen showed. Beat 1 — the slot the workbench gives it. */}
      <motion.div variants={section} custom={1} className="relative z-20 shrink-0">
        <PinnedGrid
          apps={apps}
          indexing={indexing}
          pins={pins}
          onPinsChange={onPinsChange}
          addMode={addMode}
          onToggleAdd={onToggleAdd}
        />
      </motion.div>

      <motion.div
        variants={section}
        custom={2}
        className="flex max-h-[min(38vh,420px)] min-h-0 flex-col"
      >
        <RecentFiles files={recents} apps={apps} usage={usage} loaded={recentsLoaded} />
      </motion.div>

      {/* The sheet's whole chrome: what to press, and what the machine is
          doing. Both at the quietest tier the palette allows — this strip is
          the price of dropping the panels, not a replacement for them. */}
      <motion.div
        variants={section}
        custom={3}
        data-flux-surface=""
        className="short:flex-col short:items-start short:gap-1 flex shrink-0 items-center justify-between gap-4 px-1 text-[length:var(--text-label)] text-[color:var(--text-tertiary)]"
      >
        <div className="flex items-center gap-4">
          <span>
            <kbd className="font-mono text-[var(--text-secondary)]">Alt+1-9</kbd> pinned
          </span>
          <span>
            <kbd className="font-mono text-[var(--text-secondary)]">Esc</kbd> close
          </span>
        </div>
        <SystemRings variant="line" />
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

  const layout = resolveLayout(config.layout);

  if (layout === "sheet") {
    return (
      // The same scroll shell as the workbench below, and for the same reason:
      // `body` has `overflow: hidden`, so without it a viewport too short for
      // the content cuts the bottom off instead of scrolling.
      <div className="h-full overflow-y-auto p-6">
        <CommandSheet
          apps={apps}
          commands={config.commands ?? []}
          recents={recents}
          recentsLoaded={recentsLoaded}
          usage={usage}
          indexing={indexing}
          query={query}
          onQueryChange={setQuery}
          addMode={addMode}
          onPin={pin}
          pins={config.pins}
          onPinsChange={setPins}
          onToggleAdd={toggleAdd}
          onOpenSettings={onOpenSettings}
          searchInput={searchInput}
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
    <div className="mx-auto flex h-full min-h-0 max-w-[1500px] flex-col gap-4 overflow-y-auto p-6">
      {/* `items-start` so neither column is stretched to the other's height: the
          right column has no growing member, so stretching only ever produced
          tall empty panels. Below the breakpoint the two columns stack, which is
          what turns the whole page into one scrollable single-column list. */}
      {/* `shrink-0` is load-bearing, not decoration. Without it this row is the
          one shrinkable item in the scroll container, so a viewport too short
          for the content squashed the row's *box* to nothing while its children
          kept their heights and drew straight over the bottom row and the
          footer — the same truncation finding 1 is about, wearing a different
          hat. Fixed, the squeeze goes to the scrollbar instead. */}
      <div className="flux-sheet short:flex-col short:items-stretch flex min-h-0 shrink-0 items-start gap-2 p-3">
        {/* Center column: rail on its left edge, then search / pinned / recent. */}
        {/* gap-4 like every other gap in the overlay; it was the lone gap-3. */}
        <div className="flex min-w-0 flex-1 gap-4">
          <IconRail onOpenSettings={onOpenSettings} />

          <div className="flex min-w-0 flex-1 flex-col gap-4">
            {/* Above everything below it, so the results dropdown is never
                painted over by the Pinned or Recent card. */}
            <motion.div variants={section} custom={0} className="relative z-30">
              <SearchBar
                apps={apps}
                commands={config.commands ?? []}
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
            <motion.div variants={section} custom={1} className="relative z-20 shrink-0">
              <PinnedGrid
                apps={apps}
                indexing={indexing}
                pins={config.pins}
                onPinsChange={setPins}
                addMode={addMode}
                onToggleAdd={toggleAdd}
              />
            </motion.div>

            {/* A height budget rather than `flex-1`. Filling the column made
                Recent the only card that grew, so on a 4K screen it bottomed out
                ~484px below where the right column stopped and the composition
                never closed. Capped, the list scrolls inside itself — which is
                what "View all" already assumed.

                What the cap leaves is a ~274px band of bare dim between the
                bottom row and the footer at 2099×1181 CSS (this 4K display),
                and it is left there on purpose. The two candidate fixes both
                move the emptiness rather than remove it: growing the right
                column closes at most the 151px by which it falls short of this
                one, and buys that by inflating two cards that have nothing more
                to show — the same tall-empty-panel problem `self-start` was
                added to the icon rail to fix — while lifting the Recent cap
                puts the composition back where this comment starts. A truly
                closed 4K layout wants the vertical space distributed, and that
                fights the top-anchoring the short-viewport scroll depends on.
                */}
            <motion.div
              variants={section}
              custom={2}
              className="flex max-h-[min(46vh,520px)] min-h-0 flex-col"
            >
              <RecentFiles files={recents} apps={apps} usage={usage} loaded={recentsLoaded} />
            </motion.div>
          </div>
        </div>

        {/* Right column: tools and system stats. Both are ambient, which each
            card says for itself through `Card`'s `tone="quiet"`.
            Stacked, it goes two-up rather than full width: Tools is a fixed
            three-column grid of aspect-square tiles, so handing it 1010px blew
            one 257px card up to 708px and cost the folded region a whole
            screen of scrolling. */}
        <motion.div
          variants={section}
          custom={1}
          className="short:grid short:w-full short:grid-cols-2 flex w-[clamp(280px,26vw,340px)] shrink-0 flex-col gap-4"
        >
          <ToolsGrid onOpenSettings={onOpenSettings} />
          <SystemRings />
        </motion.div>
      </div>

      {/* Bottom row. */}
      {/* The tracks follow what each card actually holds. The old
          1.2fr/1fr/1.4fr gave Workspaces 370px of card around a single 140px
          button while Active Apps — the one genuinely variable, scrolling list —
          had to make do with a share rather than the remainder. So Workspaces
          gets a floor and the smallest share, and Active Apps gets the most.

          Quick Actions sits between them rather than on `auto`: it was eight
          fixed 40px buttons when this was written, which `auto` would have sized
          exactly, but it is now two rows of four flexible ones — and against
          `min-w-0` children `auto` resolves to min-content and wraps the labels.

          minmax(0, …) on that last track rather than a bare fr: a grid track's
          default minimum is its content, so the active-apps strip — as wide as
          the number of open windows — would push the other two columns down to
          their icons. */}
      <motion.div
        variants={section}
        custom={2}
        className="short:grid-cols-1 grid shrink-0 grid-cols-[minmax(0,1.7fr)_minmax(190px,0.5fr)_minmax(0,1fr)] gap-4"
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

      <Footer version={version} onOpenSettings={onOpenSettings} />
    </div>
  );
}

export default Overlay;
