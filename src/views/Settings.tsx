import { useEffect, useState } from "react";

import About from "../components/settings/About";
import Appearance from "../components/settings/Appearance";
import General from "../components/settings/General";
import Pins from "../components/settings/Pins";
import Workspaces from "../components/settings/Workspaces";
import { indexApps, type AppEntry, type FluxConfig } from "../lib/commands";
import type { UseConfig } from "../lib/useConfig";

/**
 * Settings replaces the overlay grid inside the same window rather than opening
 * a second one: a separate window would need its own hotkey handling, its own
 * dismissal rules and its own copy of the config, and the overlay is already
 * full-screen chrome the user is looking at.
 *
 * The app index is fetched here rather than handed down from Overlay — the two
 * views never exist at once, so there is nothing to share, and the index is a
 * Start Menu scan that should not run for a user who never opens Settings.
 *
 * Esc is not handled here. App owns it: from Settings it means "back to the
 * overlay", and the controls that need it first — hotkey arming, the delete
 * dialog, a text field with something in it — take it in the capture phase
 * before App's listener ever sees it.
 */

const SECTIONS = [
  { id: "general", label: "General" },
  { id: "appearance", label: "Appearance" },
  { id: "pins", label: "Pins" },
  { id: "workspaces", label: "Workspaces" },
  { id: "about", label: "About" },
] as const;

type SectionId = (typeof SECTIONS)[number]["id"];

interface SettingsProps {
  config: FluxConfig;
  /** `useConfig().update`; owned by App so there is one write queue. */
  onUpdate: UseConfig["update"];
  onBack: () => void;
}

export function Settings({ config, onUpdate, onBack }: SettingsProps) {
  const [section, setSection] = useState<SectionId>("general");
  const [apps, setApps] = useState<AppEntry[]>([]);

  useEffect(() => {
    let live = true;
    indexApps().then(
      (list) => live && setApps(list),
      (e) => console.error("flux: app index failed", e),
    );
    return () => {
      live = false;
    };
  }, []);

  return (
    <div className="mx-auto flex h-full max-w-[1100px] flex-col gap-4 p-6">
      <header data-flux-surface="" className="flex shrink-0 items-center gap-4">
        <button
          type="button"
          aria-label="Back to the overlay"
          onClick={onBack}
          className="flex h-9 items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 text-xs text-white/70 transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          <span aria-hidden="true">←</span>
          Back
        </button>
        <h1 className="text-sm font-semibold uppercase tracking-[0.14em] text-white/50">
          Settings
        </h1>
        <span className="ml-auto text-xs text-white/30">
          Esc returns to the overlay
        </span>
      </header>

      <div className="flex min-h-0 flex-1 gap-4">
        {/* Reads the panel tokens for the same reason `Card` does: a surface
            setting that visibly skipped the nav would look like a bug. */}
        <nav
          aria-label="Settings sections"
          data-flux-surface=""
          className="flex w-44 shrink-0 flex-col gap-1 rounded-2xl border p-2"
          style={{
            background: "var(--panel-bg)",
            borderColor: "var(--panel-border)",
            backdropFilter: "blur(var(--panel-blur))",
          }}
        >
          {SECTIONS.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-current={section === item.id ? "page" : undefined}
              onClick={() => setSection(item.id)}
              className={`rounded-lg px-3 py-2 text-left text-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                section === item.id
                  ? "bg-[var(--accent-soft)] text-white/90"
                  : "text-white/50 hover:bg-white/10 hover:text-white/80"
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>

        {/* The pane scrolls on its own so the nav and the Back button stay put. */}
        <div className="flux-scroll min-w-0 flex-1 overflow-y-auto pr-1">
          {section === "general" && <General config={config} update={onUpdate} />}
          {section === "appearance" && <Appearance config={config} update={onUpdate} />}
          {section === "pins" && <Pins config={config} update={onUpdate} apps={apps} />}
          {section === "workspaces" && (
            <Workspaces config={config} update={onUpdate} apps={apps} />
          )}
          {section === "about" && <About update={onUpdate} />}
        </div>
      </div>
    </div>
  );
}

export default Settings;
