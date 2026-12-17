import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";

import {
  WIDGET_THEMES,
  WIDGET_THEME_HINTS,
  WIDGET_THEME_LABELS,
  THEME_REFUSAL_TEXT,
  USER_THEME_PREFIX,
  isUserTheme,
} from "../../lib/widgetTheme";
import { themePaint } from "../../lib/themePaint";
import { useThemeStatus, type DisabledTheme } from "../../lib/themeStatus";
import {
  THEMES_CHANGED_EVENT,
  importTheme,
  listWidgetThemes,
  openThemesFolder,
  type FluxConfig,
  type UserTheme,
} from "../../lib/commands";
import Card from "../Card";
import MotionPreview from "./MotionPreview";
import { SwitchRow } from "./controls";
import { AccentSwatches, MotionPicker, OptionButton } from "../AppearancePickers";
import {
  HIGH_CONTRAST_HINTS,
  HIGH_CONTRAST_LABELS,
  HIGH_CONTRAST_MODES,
  SURFACES,
  SURFACE_DIM_FLOOR,
  SURFACE_HINTS,
  SURFACE_LABELS,
  resolveAccent,
  resolveHighContrast,
  resolveMotionName,
  resolveOpacity,
  resolveSurface,
} from "../../lib/appearance";
import type { UseConfig } from "../../lib/useConfig";

/**
 * Everything about how Flux looks and moves, in one place.
 *
 * The preview sits beside the controls rather than under them, because the
 * point of it is to be visible while you are picking — a preview you have to
 * scroll to is a preview nobody watches.
 *
 * Which option is lit is decided by the resolvers, never by comparing the raw
 * config string: an install that still says `orange` has to show Amber as the
 * current accent, and a hand-edited nonsense value has to light the fallback
 * the app is actually painting rather than nothing at all.
 */

const OPACITY = { max: 1, step: 0.05 };

/**
 * Why each treatment's dim stops where it does.
 *
 * The floors themselves live in `appearance.ts` beside the resolvers (ST-13):
 * they are read-side clamps applied to what is *painted* rather than to what is
 * stored, so the slider and the app have to agree about them and neither may
 * keep its own copy. Glass stops at 60%, which is how AX-4's one failing cell —
 * tertiary text on glass at dim 0.5 over a white wallpaper — is resolved;
 * minimal stops at 75%; solid keeps the full range and needs no line.
 */
const DIM_NOTE: Record<string, string> = {
  glass: " Glass is thin enough that the dim carries the text, so it stops at 60%.",
  minimal: " Minimal panels are thin enough that the dim carries the text, so it stops at 80%.",
  solid: "",
};

const DISABLED_BECAUSE: Record<DisabledTheme["reason"], string> = {
  "search-hidden": "hid the search field",
  slow: "kept the processor busy",
};

/**
 * Whether css-tree found anything it could not read in a stylesheet. The parser
 * is imported on demand so the builder's dependency stays out of the entry
 * bundle; until it arrives, or when it fails to, nothing is reported.
 */
function useUnreadableRules(css: string | null): boolean {
  const [unreadable, setUnreadable] = useState(false);
  useEffect(() => {
    setUnreadable(false);
    if (css === null) return;
    let live = true;
    import("css-tree").then(
      ({ parse }) => {
        let errors = 0;
        parse(css, { onParseError: () => void errors++ });
        if (live) setUnreadable(errors > 0);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [css]);
  return unreadable;
}

const fileOf = (t: UserTheme) => `${t.id.slice(USER_THEME_PREFIX.length)}.css`;

interface SectionProps {
  config: FluxConfig;
  update: UseConfig["update"];
}

export function Appearance({ config, update }: SectionProps) {
  const accent = resolveAccent(config.accent);
  const surface = resolveSurface(config.surface);
  const motionName = resolveMotionName(config.motion);

  // The theme files, re-listed whenever the folder changes — `themes::watch`
  // announces that on its own event. Null until the first read lands.
  const [userThemes, setUserThemes] = useState<UserTheme[] | null>(null);
  useEffect(() => {
    let live = true;
    const read = () =>
      listWidgetThemes().then(
        (list) => live && setUserThemes(list),
        (e) => console.error("flux: widget themes failed", e),
      );
    void read();
    let stop: (() => void) | undefined;
    listen(THEMES_CHANGED_EVENT, read)
      .then((off) => (live ? (stop = off) : off()))
      .catch(() => {});
    return () => {
      live = false;
      stop?.();
    };
  }, []);
  // Rust writes `widget_theme` and `launcher_follows_widgets` and announces the
  // change, which `useConfig` already hears, so the page only reports the result.
  const [importNote, setImportNote] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const runImport = () => {
    setImporting(true);
    importTheme()
      .then((r) => {
        if (r.status === "imported") {
          setImportNote(
            `Imported ${r.name} as ${r.file}. It is now your widget theme, and "Launcher matches widget theme" is on. A theme can change any text Flux shows, so import only themes you trust.`,
          );
        } else if (r.status === "refused") {
          setImportNote(`${r.name} was not imported: ${THEME_REFUSAL_TEXT[r.reason]}`);
        } else {
          setImportNote(null);
        }
      })
      .catch((e) => setImportNote(`Import failed: ${String(e)}`))
      .finally(() => setImporting(false));
  };
  const themeStatus = useThemeStatus();
  const picked = config.widget_theme;
  const pickedFile = userThemes?.find((t) => t.id === picked);
  const paint = themePaint(
    picked,
    !isUserTheme(picked)
      ? { status: "none" }
      : userThemes === null
        ? { status: "loading" }
        : pickedFile
          ? { status: "ready", theme: pickedFile }
          : { status: "missing" },
    config.high_contrast,
    themeStatus,
  );
  const unreadable = useUnreadableRules(paint.user?.css ?? null);
  const turnedOff =
    !themeStatus.safe_mode &&
    pickedFile &&
    themeStatus.disabled?.id === pickedFile.id &&
    !paint.user &&
    pickedFile.refused === null
      ? themeStatus.disabled
      : null;
  const themeNotice = themeStatus.safe_mode
    ? "Safe mode: themes are off until the launcher is next hidden."
    : turnedOff && pickedFile
      ? `${pickedFile.name} was turned off because it ${DISABLED_BECAUSE[turnedOff.reason]}. Edit the file or pick another theme.`
      : unreadable && paint.user
        ? `Part of ${paint.user.name} could not be read, so those rules are skipped.`
        : isUserTheme(picked) && userThemes !== null && !paint.user
          ? pickedFile?.refused
            ? `${pickedFile.name} is not in use: ${THEME_REFUSAL_TEXT[pickedFile.refused]} Flux is painting ${WIDGET_THEME_LABELS[paint.base]} instead.`
            : `${picked!.slice(USER_THEME_PREFIX.length)}.css is no longer in the themes folder. Flux is painting Slate instead.`
          : null;
  // A theme file in use lights its own button; otherwise the built-in that is
  // actually painted is what is lit, so the page never disagrees with the desktop.
  const litBuiltin = paint.user ? null : paint.base;
  const highContrast = resolveHighContrast(config.high_contrast);

  // The floor for the treatment that is on, and the value actually painted.
  // A stored value below the floor would otherwise leave the thumb pinned at a
  // position that disagrees with the number beside it.
  const dimMin = SURFACE_DIM_FLOOR[surface];
  const dim = resolveOpacity(config.opacity, surface);

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,17rem)] lg:items-start">
      <div className="flex min-w-0 flex-col gap-4">
        <Card title="Accent">
          <AccentSwatches value={accent} onChange={(id) => void update({ accent: id })} />
        </Card>

        {/* The desktop widgets are dressed separately from the overlay: they
            sit on the wallpaper rather than over it, so what reads well there
            is a different question. One switch covers every card — see
            `widgetTheme.ts`. */}
        <Card title="Widget theme">
          <div
            role="group"
            aria-label="Widget theme"
            className="grid grid-cols-2 gap-2 sm:grid-cols-4"
          >
            {WIDGET_THEMES.map((id) => (
              <OptionButton
                key={id}
                label={WIDGET_THEME_LABELS[id]}
                hint={WIDGET_THEME_HINTS[id]}
                active={litBuiltin === id}
                onClick={() => void update({ widget_theme: id })}
              />
            ))}
            {(userThemes ?? []).map((theme) => (
              <OptionButton
                key={theme.id}
                label={theme.name}
                hint={
                  theme.refused
                    ? `Custom · ${fileOf(theme)} — ${THEME_REFUSAL_TEXT[theme.refused]}`
                    : `Custom · ${fileOf(theme)} — ${theme.hint}`
                }
                disabled={theme.refused !== null}
                active={paint.user?.id === theme.id}
                onClick={() => void update({ widget_theme: theme.id })}
              />
            ))}
          </div>
          {themeNotice && (
            <p role="status" className="mt-3 text-xs text-[var(--text-secondary)]">
              {themeNotice}
            </p>
          )}
          <div className="mt-3 flex items-center gap-3">
            <button
              type="button"
              onClick={() =>
                openThemesFolder().catch((e) => console.error("flux: themes folder failed", e))
              }
              className="rounded-md border border-[var(--border)] px-3 py-1.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
            >
              Open themes folder
            </button>
            <button
              type="button"
              disabled={importing}
              onClick={runImport}
              className="rounded-md border border-[var(--border)] px-3 py-1.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] disabled:opacity-60"
            >
              Import theme…
            </button>
            <p className="text-xs text-[var(--text-tertiary)]">
              Each <code>.css</code> file there is a theme. Saving one redraws the widgets. A theme
              can change any text Flux shows, so import only themes you trust.
            </p>
          </div>
          {importNote && (
            <p role="status" className="mt-3 text-xs text-[var(--text-secondary)]">
              {importNote}
            </p>
          )}
        </Card>

        <Card title="Surface">
          <div
            role="group"
            aria-label="Panel surface"
            className="grid grid-cols-2 gap-2 sm:grid-cols-3"
          >
            {SURFACES.map((id) => (
              <OptionButton
                key={id}
                label={SURFACE_LABELS[id]}
                hint={SURFACE_HINTS[id]}
                active={surface === id}
                // Picking a treatment drags the dim up with it when it is below
                // that treatment's floor, in the same write — otherwise the app
                // would spend a frame in the combination the floor exists to
                // prevent, and the saved config would still hold it.
                onClick={() =>
                  void update(
                    config.opacity < SURFACE_DIM_FLOOR[id]
                      ? { surface: id, opacity: SURFACE_DIM_FLOOR[id] }
                      : { surface: id },
                  )
                }
              />
            ))}
          </div>
          <div className="mt-3">
            <SwitchRow
              title="Launcher matches widget theme"
              description="The launcher takes the widget theme's colours, type and corners instead of the surface above."
              checked={config.launcher_follows_widgets}
              onToggle={() => void update({ launcher_follows_widgets: !config.launcher_follows_widgets })}
            />
          </div>
        </Card>

        {/* ST-14 / AX-6. Two options, not a switch, because "off" is not one of
            them: Flux follows Windows whether or not this control exists, and
            what the user is choosing is whether to have the treatment *without*
            Windows asking for it. */}
        <Card title="High contrast">
          <div
            role="group"
            aria-label="High contrast"
            className="grid grid-cols-1 gap-2 sm:grid-cols-2"
          >
            {HIGH_CONTRAST_MODES.map((id) => (
              <OptionButton
                key={id}
                label={HIGH_CONTRAST_LABELS[id]}
                hint={HIGH_CONTRAST_HINTS[id]}
                active={highContrast === id}
                onClick={() => void update({ high_contrast: id })}
              />
            ))}
          </div>
          <p className="mt-2 text-xs text-[var(--text-tertiary)]">
            Under high contrast Flux drops glass and blur entirely, paints on your system colours,
            replaces the accent with the system highlight, and draws a border on every control.
          </p>
        </Card>

        <Card title="Motion">
          <MotionPicker value={motionName} onChange={(id) => void update({ motion: id })} />
        </Card>

        <Card title="Background dim">
          <div className="flex items-center gap-4">
            <input
              type="range"
              aria-label="Background dim"
              min={dimMin}
              max={OPACITY.max}
              step={OPACITY.step}
              value={dim}
              // Every step writes. The write queue serialises them and the last
              // one wins, so a drag costs a handful of small saves and the dim
              // follows the thumb — which is the whole point of the control.
              onChange={(e) => void update({ opacity: Number(e.target.value) })}
              // AX-9: the control's box is 24 px tall so the pointer target
              // clears the floor; the 6 px track it used to be is now drawn on
              // the range's own track pseudo-element, so nothing about the
              // slider's appearance changed.
              className="h-6 flex-1 cursor-pointer appearance-none bg-transparent accent-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0a0a0e] [&::-webkit-slider-runnable-track]:h-1.5 [&::-webkit-slider-runnable-track]:rounded-full [&::-webkit-slider-runnable-track]:bg-white/10"
            />
            <span className="w-10 shrink-0 text-right font-mono text-xs tabular-nums text-[var(--text-secondary)]">
              {Math.round(dim * 100)}%
            </span>
          </div>
          <p className="mt-2 text-xs text-[var(--text-tertiary)]">
            How much of the desktop the overlay hides behind it.
            {DIM_NOTE[surface]}
          </p>
        </Card>
      </div>

      <Card title="Preview" className="lg:sticky lg:top-0">
        {/* Keyed on the preset so the miniature is rebuilt — and replays — the
            moment the vocabulary under it changes. */}
        <MotionPreview replay={motionName} />
        <p className="mt-3 text-xs text-[var(--text-tertiary)]">
          Replays whenever you pick a motion preset. Hover a tile to feel it.
        </p>
      </Card>
    </div>
  );
}

export default Appearance;
