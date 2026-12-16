import { useEffect, useRef } from "react";

import Card from "../Card";
import { formatHotkey } from "../../lib/hotkey";
import type { FluxConfig } from "../../lib/commands";

/**
 * OB-11: the one-screen "What's new" sheet an upgraded install sees once.
 *
 * Shown to a user who already had Flux — `onboarded` is true, so they never met
 * the two new onboarding steps — and never on a fresh install, which had
 * onboarding instead. It lists the new features *with their keys*, because the
 * keys are the part an existing user cannot discover by looking.
 *
 * It offers "Set these up", which is the two new steps as a standalone flow,
 * and "Not now", which is a first-class outcome: OB-10's guarantee is that an
 * upgrade changes no setting and starts no background work that was not running
 * before, so dismissing this sheet has to be exactly as safe as reading it.
 */

/**
 * Where the "shown once" flag lives.
 *
 * `localStorage` rather than a config field, deliberately. The flag is a
 * per-machine UI fact with no meaning to Rust, and adding a field to
 * `FluxConfig` for it would mean a schema migration on every existing install —
 * OB-10's own requirement is that an upgrade changes nothing, and a schema bump
 * whose only content is "we showed you a sheet" is the least defensible reason
 * to rewrite somebody's settings file. It survives a restart, which is what
 * OB-11's acceptance asks of it.
 *
 * Versioned, so a later release can show its own sheet without inventing a
 * second key.
 */
export const WHATS_NEW_KEY = "flux.whatsNew.v1";

/** Whether this install should be shown the sheet. */
export function shouldShowWhatsNew(config: FluxConfig | null): boolean {
  // A fresh install had onboarding, which covers all of this; only an upgrader
  // arrives already onboarded and never having seen the new steps.
  if (!config?.onboarded) return false;
  try {
    return window.localStorage.getItem(WHATS_NEW_KEY) === null;
  } catch {
    // A browser or policy that refuses storage: show nothing rather than show
    // it on every launch, which would be far more annoying than missing it.
    return false;
  }
}

/** Records the dismissal. Failures are ignored — the worst case is one repeat. */
export function markWhatsNewSeen(): void {
  try {
    window.localStorage.setItem(WHATS_NEW_KEY, String(Date.now()));
  } catch {
    /* storage refused; the sheet reappears once, which is survivable */
  }
}

export function WhatsNew({
  config,
  onSetUp,
  onDismiss,
}: {
  config: FluxConfig;
  onSetUp: () => void;
  onDismiss: () => void;
}) {
  const dismiss = useRef<HTMLButtonElement>(null);

  // Focus lands on "Not now" rather than on "Set these up", for the reason
  // ConfirmDialog focuses Cancel: the button under a stray keypress should be
  // the one that changes nothing.
  useEffect(() => dismiss.current?.focus(), []);

  const rows: Array<{ what: string; key: string | null }> = [
    { what: "Clipboard history, off until you turn it on", key: config.clipboard_hotkey },
    { what: "Snippets, with typed triggers you can switch on", key: null },
    { what: "Quick Look — preview a file without opening it", key: "Space" },
    { what: "Switch the sound output without opening anything", key: config.audio_cycle_hotkey },
    { what: "Wi-Fi, Bluetooth and dark mode from the overlay's right column", key: null },
  ];

  return (
    <div className="flex h-full items-center justify-center p-6">
      <Card className="flex w-[clamp(420px,40vw,620px)] flex-col">
        <h2 data-lpart="wordmark" className="flux-display text-xl font-bold text-[var(--text-primary)]">
          What's new in Flux
        </h2>
        <p className="mb-4 mt-1 text-sm text-[var(--text-secondary)]">
          Your settings are exactly as you left them. Nothing here has been turned on for you.
        </p>

        <ul className="flex flex-col gap-2">
          {rows.map((row) => (
            <li key={row.what} className="flex items-baseline justify-between gap-4">
              <span className="text-sm text-[var(--text-secondary)]">{row.what}</span>
              {row.key && (
                <kbd data-lpart="kbd" className="shrink-0 rounded border border-white/10 bg-black/25 px-1.5 py-0.5 font-mono text-xs text-[var(--text-tertiary)]">
                  {formatHotkey(row.key)}
                </kbd>
              )}
            </li>
          ))}
        </ul>

        <footer className="mt-5 flex items-center justify-end gap-2 border-t border-white/10 pt-4">
          <button
            ref={dismiss}
            type="button"
            onClick={onDismiss}
            className="rounded-lg px-3 py-1.5 text-xs text-[var(--text-tertiary)] transition hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
          >
            Not now
          </button>
          <button
            type="button"
            onClick={onSetUp}
            className="flux-btn flux-btn-primary rounded-lg border border-[var(--accent)] bg-[var(--accent-soft)] px-4 py-1.5 text-xs text-[var(--text-primary)] transition hover:bg-[var(--accent-glow)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
          >
            Set these up
          </button>
        </footer>
      </Card>
    </div>
  );
}

export default WhatsNew;
