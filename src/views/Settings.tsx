import { useEffect, useState } from "react";

import About from "../components/settings/About";
import Appearance from "../components/settings/Appearance";
import Clipboard from "../components/settings/Clipboard";
import Commands from "../components/settings/Commands";
import Diagnostics from "../components/settings/Diagnostics";
import General from "../components/settings/General";
import Privacy from "../components/settings/Privacy";
import Search from "../components/settings/Search";
import Snippets from "../components/settings/Snippets";
import { peekSettingsSnippet } from "../lib/openView";
import Windows from "../components/settings/Windows";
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

/**
 * ST-1's rail, in this order — as amended.
 *
 * **The amendment, recorded because ST-1 is a list and this changes it.** ST-1
 * names nine pages ending in Advanced. This rail has ten and ends in
 * Diagnostics, and the difference is two deliberate decisions:
 *
 *   - **Commands** is here because it already was, before this section was
 *     written. A `/command` is authored content the user owns, exactly like a
 *     snippet, and there is no other page it belongs on; folding it into
 *     General would put a list editor beside the shortcut rows. ST-1's stated
 *     reason for capping the rail is that it must fit a 768 px-tall laptop at
 *     125% scaling — ten rows at 36 px plus padding is ~380 px, so the cap is
 *     not what nine was protecting and the tenth row does not breach it.
 *   - **Diagnostics** is ST-1's Advanced, renamed. It carries §4.8's read-outs
 *     *and* §4.7's three actions, and calling it Advanced would send a user
 *     looking for "why is Flux slow" past a word that means "here be dragons".
 *
 * Pins and Workspaces are groups inside General rather than top-level pages,
 * for ST-1's own reason.
 */
export const SECTIONS = [
  { id: "general", label: "General" },
  { id: "search", label: "Search" },
  { id: "windows", label: "Windows" },
  { id: "clipboard", label: "Clipboard" },
  { id: "snippets", label: "Snippets" },
  { id: "commands", label: "Commands" },
  { id: "appearance", label: "Appearance" },
  { id: "privacy", label: "Privacy" },
  { id: "diagnostics", label: "Diagnostics" },
  { id: "about", label: "About" },
] as const;

type SectionId = (typeof SECTIONS)[number]["id"];

interface SettingsProps {
  config: FluxConfig;
  /** `useConfig().update`; owned by App so there is one write queue. */
  onUpdate: UseConfig["update"];
  onBack: () => void;
  /** ST-17's "Re-run onboarding". App owns the branch, so App owns the flip. */
  onRerunOnboarding?: () => void;
}

export function Settings({ config, onUpdate, onBack, onRerunOnboarding }: SettingsProps) {
  // SI-17: a snippet row's `Shift+Enter` stages an id and swaps to this view,
  // so the page it opens on is decided by whether one is waiting. Read rather
  // than taken — the Snippets page itself consumes the id, and taking it here
  // would leave that page with nothing to scroll to.
  const [section, setSection] = useState<SectionId>(() =>
    peekSettingsSnippet() ? "snippets" : "general",
  );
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
          className="flex h-9 items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 text-xs text-[var(--text-secondary)] transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
        >
          <span aria-hidden="true">←</span>
          Back
        </button>
        {/* The page title, not a caps eyebrow. Caps eyebrows are the *section*
            rank — the Card headings below are the same idea — so a page
            announcing itself in the same style at 2px larger left the two ranks
            indistinguishable. */}
        <h1
          className="flux-display shrink-0 font-bold text-[var(--text-primary)]"
          style={{ fontSize: "var(--text-title)" }}
        >
          Settings
        </h1>
        <span
          className="ml-auto text-[var(--text-tertiary)]"
          style={{ fontSize: "var(--text-label)" }}
        >
          Esc returns to the overlay
        </span>
      </header>

      <div className="flex min-h-0 flex-1 gap-4">
        {/* Reads the panel tokens for the same reason `Card` does: a surface
            setting that visibly skipped the nav would look like a bug.

            `self-start` is load-bearing: stretched to the row's height, five
            items sat in a panel as tall as the display, so its bottom corners
            were off-screen and the rounded glass read as sheared off — on a 4K
            screen a ~1000px rail beside ~200px of content. Height-to-content
            keeps all four corners on screen and the two columns in proportion.
            The pane beside it still stretches, which is what bounds its
            scroll. */}
        <nav
          aria-label="Settings sections"
          data-flux-surface=""
          // `max-h-full` with its own scroll is AX-11's half: at 200 % text on
          // a 1366×768 screen the ten entries are taller than the row, and
          // `self-start` let them run off the bottom of a page whose body does
          // not scroll — Diagnostics and About were reachable by Tab, which
          // scrolls focus into view, and by nothing a mouse could do. The rail
          // still sizes to its content whenever it fits, so the corners the
          // comment above is about stay on screen.
          className="flux-liquid-panel flux-scroll flex max-h-full w-44 shrink-0 self-start flex-col gap-1 overflow-y-auto rounded-2xl border p-2"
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
              className={`rounded-lg px-3 py-2 text-left text-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] ${
                section === item.id
                  ? "bg-[var(--seam)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:bg-white/10 hover:text-[var(--text-primary)]"
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>

        {/* The pane scrolls on its own so the nav and the Back button stay put. */}
        <div className="flux-scroll min-w-0 flex-1 overflow-y-auto pr-1">
          {section === "general" && <General config={config} update={onUpdate} apps={apps} />}
          {section === "search" && <Search config={config} update={onUpdate} />}
          {section === "windows" && <Windows config={config} update={onUpdate} />}
          {section === "clipboard" && <Clipboard config={config} update={onUpdate} />}
          {section === "snippets" && <Snippets config={config} update={onUpdate} />}
          {section === "commands" && <Commands config={config} update={onUpdate} />}
          {section === "appearance" && <Appearance config={config} update={onUpdate} />}
          {section === "privacy" && <Privacy update={onUpdate} />}
          {section === "diagnostics" && (
            <Diagnostics
              config={config}
              update={onUpdate}
              onRerunOnboarding={onRerunOnboarding}
            />
          )}
          {section === "about" && <About update={onUpdate} />}
        </div>
      </div>
    </div>
  );
}

export default Settings;
