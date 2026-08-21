import { useCallback, useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";

import Card from "../components/Card";
import PinnedGrid from "../components/PinnedGrid";
import RecentFiles from "../components/RecentFiles";
import SearchBar from "../components/SearchBar";
import { useRefresh } from "../lib/RefreshProvider";
import type { UseConfig } from "../lib/useConfig";
import {
  getRecentFiles,
  indexApps,
  type AppEntry,
  type FluxConfig,
  type RecentFile,
} from "../lib/commands";

/**
 * The overlay shell. The centre column is live (Task 10); the right column and
 * bottom row are still `<Slot>` holes for Tasks 11-12.
 *
 * The app index and the recent-file list are fetched here rather than in the
 * components, because the search bar and the pinned grid both read the index
 * and two copies would mean two Start Menu scans per showing.
 */

/** A labelled hole in the layout, so the shell reads honestly while empty. */
function Slot({ label, className = "" }: { label: string; className?: string }) {
  return (
    <div
      className={`flex items-center justify-center rounded-xl border border-dashed border-white/10 text-xs text-white/25 ${className}`}
    >
      {label}
    </div>
  );
}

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
  return (
    <nav
      aria-label="Sections"
      data-flux-surface=""
      className="flex w-14 flex-col items-center gap-2 rounded-2xl border border-white/10 bg-white/5 py-3 backdrop-blur-xl"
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
    </nav>
  );
}

function Footer({ version }: { version: string }) {
  return (
    <footer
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
    </footer>
  );
}

interface OverlayProps {
  config: FluxConfig;
  /** `useConfig().update`; owned by App so there is one write queue. */
  onUpdate: UseConfig["update"];
  onOpenSettings: () => void;
}

export function Overlay({ config, onUpdate, onOpenSettings }: OverlayProps) {
  const [version, setVersion] = useState("");
  const [apps, setApps] = useState<AppEntry[]>([]);
  const [recents, setRecents] = useState<RecentFile[]>([]);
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
    indexApps().then(
      (list) => live && setApps(list),
      (e) => console.error("flux: app index failed", e),
    );
    getRecentFiles().then(
      (list) => live && setRecents(list),
      (e) => console.error("flux: recent files failed", e),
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
      void onUpdate({ pins: [...config.pins, path] });
    },
    [config.pins, onUpdate],
  );

  return (
    <div className="mx-auto flex h-full max-w-[1500px] flex-col gap-4 p-6">
      <div className="flex min-h-0 flex-1 gap-4">
        {/* Center column: rail on its left edge, then search / pinned / recent. */}
        <div className="flex min-w-0 flex-1 gap-3">
          <IconRail onOpenSettings={onOpenSettings} />

          <div className="flex min-w-0 flex-1 flex-col gap-4">
            <SearchBar
              apps={apps}
              recents={recents}
              query={query}
              onQueryChange={setQuery}
              addMode={addMode}
              onPin={pin}
              onOpenSettings={onOpenSettings}
              inputRef={searchInput}
            />

            <PinnedGrid
              apps={apps}
              pins={config.pins}
              onPinsChange={setPins}
              addMode={addMode}
              onToggleAdd={toggleAdd}
            />

            <RecentFiles files={recents} />
          </div>
        </div>

        {/* Right column: tools and system stats. */}
        <div className="flex w-[clamp(280px,26vw,340px)] shrink-0 flex-col gap-4">
          <Card title="Tools">
            <div className="grid grid-cols-3 gap-3">
              {Array.from({ length: 6 }, (_, i) => (
                <Slot key={i} label="" className="aspect-square" />
              ))}
            </div>
          </Card>

          <Card title="System">
            <div className="grid grid-cols-3 gap-3">
              {["CPU", "RAM", "SSD"].map((metric) => (
                <Slot key={metric} label={metric} className="aspect-square rounded-full" />
              ))}
            </div>
            <Slot label="Wi-Fi — Task 11" className="mt-3 h-10 shrink-0" />
          </Card>
        </div>
      </div>

      {/* Bottom row. */}
      <div className="grid shrink-0 grid-cols-[1.2fr_1fr_1.4fr] gap-4">
        <Card title="Quick Actions">
          <Slot label="QuickActions — Task 12" className="h-14" />
        </Card>
        <Card title="Workspaces">
          <Slot label="WorkspaceBar — Task 12" className="h-14" />
        </Card>
        <Card title="Active Apps">
          <Slot label="ActiveApps — Task 12" className="h-14" />
        </Card>
      </div>

      <Footer version={version} />
    </div>
  );
}

export default Overlay;
