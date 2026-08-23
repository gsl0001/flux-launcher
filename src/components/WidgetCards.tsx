import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import AppIcon from "./AppIcon";
import {
  getActiveApps,
  getRecentFiles,
  getStats,
  getUsage,
  indexApps,
  launchApp,
  openPath,
  openWidgetSettings,
  recordLaunch,
  setLaunchColumns,
  setLaunchVertical,
  setPin,
  type AppEntry,
  type RecentFile,
  type Stats,
  type Usage,
} from "../lib/commands";
import { rankByFrecency } from "../lib/frecency";
import { fuzzyScored } from "../lib/fuzzy";
import {
  folderOf,
  formatGb,
  formatSpan,
  hourLabel,
  isRunning,
  monthGrid,
  sameDay,
  splitTime,
  tileSize,
} from "../lib/widgetFacts";

/**
 * The cards the desktop widget layer can draw.
 *
 * Every card is self-contained: it owns its own polling, its own failure state
 * and its own empty state, and none of them take props beyond what the config
 * says. The layer is a list of them and nothing more, which is what lets the
 * order and the selection live in the config as plain strings.
 *
 * They share one rule the overlay's panels do not: nothing here is a loading
 * spinner and nothing here is an alert. This layer is on screen while the user
 * is doing something else, so a card with no answer yet says so quietly and
 * waits — a widget that flashes for attention is a notification, and
 * notifications are not what the desktop is for.
 *
 * **Every card has two sizes.** Collapsed is the glance — the one reading you
 * put the card there for. Expanded, which is a click on the card, is the second
 * question you would otherwise have opened an app to answer: not the same
 * numbers larger, but the ones the glance had no room for. Nothing in the
 * expanded half re-states the collapsed half.
 *
 * **The visual language is deliberately not the overlay's.** The overlay is a
 * dark instrument with hairline borders and three cool-grey text tiers; these
 * are furniture on the user's wallpaper, so they follow the platform-widget
 * convention instead: a translucent material with no border at all, corners at
 * 26px, and the three neutral label tiers below. The one thing carried over is
 * the accent — `--accent`, and it names one fact per card, never two: today, on
 * the clock's weekday and again on its week strip, and nothing else anywhere.
 */

/** Meters and the clock share this: two seconds is under human patience for a
 *  number that changes, and far enough apart to stay off the CPU it measures. */
const STATS_MS = 2000;
const CLOCK_MS = 1000;
/** The weather moves in tens of minutes, so asking more often than that is
 *  someone else's bandwidth spent on nothing. */
const WEATHER_MS = 15 * 60 * 1000;
/** Recent files and the launch strip are read once per card lifetime and then
 *  on this cadence; both are disk work, and neither changes second to second. */
const FILES_MS = 60 * 1000;

const CAUTION_PCT = 70;
const WARNING_PCT = 85;

/** What a collapsed card shows of a list it could show more of. Four rows is
 *  the most that reads at a glance; the rest is what expanding is for. */
const GLANCE = 4;
/** And the most an expanded one shows, so a long list cannot grow a card past
 *  the screen. */
const FULL = 10;

/** The column every card is laid out to, and the launch strip's own geometry
 *  inside it: a tile is whatever is left of the width once the row has been
 *  divided, up to a ceiling — see `tileSize`. */
const CARD_WIDTH = 360;
const CARD_PAD = 16;
const TILE_GAP = 8;
const TILE_MAX = 60;

/** How many tiles a row may hold. Mirrors the clamp in `config.rs`, which is
 *  what a hand-edited file is held to. */
const COLUMNS_MIN = 3;
const COLUMNS_MAX = 8;

/** The dot under a running app — the same green the meters use for "fine", so
 *  one colour keeps one meaning — and the red the card wears while things are
 *  being added and removed, which is the same red a meter turns at 85%. */
const RUNNING_DOT = "#30d158";
const ALERT = "#ff453a";
/** How often the strip asks which apps are up. Enumerating every window and
 *  resolving its process is not free, and apps do not start and stop second to
 *  second. */
const RUNNING_MS = 5000;

/** How many hours of forecast the expanded weather card draws. Six fits the
 *  card's width without the columns touching, and covers the rest of an
 *  afternoon — which is the question being asked. */
const FORECAST_HOURS = 6;

/**
 * The three label tiers, as one place rather than a literal at every call site.
 *
 * White, 60% and 30% of a very slightly cool white: the platform's own ladder,
 * and the reason these read as widgets rather than as panels. They are opacity
 * on one colour, not three colours, so they hold their relationship over any
 * wallpaper the material lets through.
 */
const LABEL = {
  primary: "#ffffff",
  secondary: "rgb(235 235 245 / 0.6)",
  tertiary: "rgb(235 235 245 / 0.3)",
} as const;

/** The one line the cards draw: between rows of a list, and between a card's
 *  glance and everything it opens to show. */
const HAIRLINE = "rgb(84 84 88 / 0.36)";

/** The surface every card draws for itself. No border: the fill and the shadow
 *  do the separating, which is what keeps five of these from reading as five
 *  boxes.
 *
 *  And no `backdrop-filter`, though the design asks for one. In a transparent,
 *  undecorated window WebView2 composites the blur across the whole window rect
 *  instead of clipping it to the rounded card, so every card sat in a visible
 *  haze rectangle a good deal larger than itself. The fill carries the material
 *  on its own, which is why it is denser than it would need to be behind a
 *  blur — though not so dense that the wallpaper stops showing through, which
 *  is the whole reason these read as glass rather than as panels. */
const MATERIAL = {
  background: "rgb(28 28 30 / 0.72)",
  borderRadius: "26px",
} as const;

/** Filled track colours, on the same thresholds the overlay uses so a colour
 *  means one thing in both places. */
const meterColor = (pct: number | null) => {
  if (pct === null) return LABEL.tertiary;
  if (pct >= WARNING_PCT) return "#ff453a";
  if (pct >= CAUTION_PCT) return "#ff9f0a";
  return "#30d158";
};

/**
 * How long ago, in the shortest form that is still true.
 *
 * Minutes up to an hour, then hours up to a day, then days: a widget row has
 * room for two characters and a unit, and "14m" answers the question "is this
 * the thing I was just working on" as well as a timestamp would.
 */
const since = (ms: number) => {
  const minutes = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
};

/** Every card takes this and nothing else beyond its own data: whether the user
 *  has opened it. */
interface CardProps {
  expanded: boolean;
}

/** A card's heading. Secondary tier, never white: the content is the point. */
function Heading({ children }: { children: string }) {
  return (
    <p className="text-[13px] font-semibold" style={{ color: LABEL.secondary }}>
      {children}
    </p>
  );
}

/** What a card says when it has nothing yet, or nothing at all. */
function Quiet({ children }: { children: string }) {
  return (
    <p className="text-[13px]" style={{ color: LABEL.tertiary }}>
      {children}
    </p>
  );
}

/**
 * The material, as a component, so no card can drift from the recipe.
 *
 * The width lives here rather than on the window's root because a card is the
 * only thing that knows how wide it wants to be — a launch strip standing on
 * end is one tile across, and everything else is the full column. The window
 * measures whatever this renders, so saying it once here is enough.
 */
function Widget({
  children,
  className = "",
  width = CARD_WIDTH,
}: {
  children: ReactNode;
  className?: string;
  width?: number | string;
}) {
  return (
    <div className={`flex flex-col ${className}`} style={{ ...MATERIAL, width }}>
      {children}
    </div>
  );
}

/** One reading in an expanded card: what it is on the left, what it says on the
 *  right, aligned down the column with every other row. */
function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-[13px]" style={{ color: LABEL.secondary }}>
        {label}
      </span>
      <span className="text-[13px] font-medium tabular-nums" style={{ color: LABEL.primary }}>
        {value}
      </span>
    </div>
  );
}

/**
 * Everything a card shows only once it is opened.
 *
 * A line across the full width to say the glance has ended, and — for a card
 * whose open half is a list of readings — Settings at the foot of it, because a
 * gesture nothing on screen mentions is one only the person who wrote it knows
 * about. The clock passes `settings={false}`: what it opens to is a calendar,
 * and a calendar with a link under it is a page, not an object.
 */
function More({ children, settings = true }: { children: ReactNode; settings?: boolean }) {
  return (
    <div className="flex flex-col gap-3">
      {/* Pulled out to the card's edges, past its padding: a rule that stops
          short of the sides reads as an underline for the row above it. */}
      <span aria-hidden="true" className="-mx-6 h-px" style={{ background: HAIRLINE }} />
      {children}
      {settings && (
        <button
          type="button"
          onClick={() =>
            openWidgetSettings().catch((e) => console.error("flux: settings failed", e))
          }
          className="self-start text-[13px] transition-colors focus-visible:outline-none"
          style={{ color: LABEL.tertiary }}
          onPointerEnter={(e) => (e.currentTarget.style.color = LABEL.secondary)}
          onPointerLeave={(e) => (e.currentTarget.style.color = LABEL.tertiary)}
        >
          Settings…
        </button>
      )}
    </div>
  );
}

/**
 * The clock, and — opened — the month it sits in.
 *
 * The face is two things side by side rather than three lines stacked: the time
 * takes the left, and the day and date take the right, set small and aligned to
 * the time's own baseline. Three left-aligned lines used a third of the card's
 * width and left the rest empty, and gave the weekday and the date the same
 * weight as each other when only one of them is what you look for.
 *
 * The meridiem rides with the time at label size — the old face dropped it, and
 * a desktop clock reading "7:18" beside a calendar is a clock that could be
 * either end of the day. A 24-hour locale never produces one, and none appears.
 */
export function ClockCard({ expanded }: CardProps) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), CLOCK_MS);
    return () => clearInterval(id);
  }, []);

  const { clock, meridiem } = splitTime(
    now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }),
  );

  return (
    <Widget className="gap-0.5 px-6 pt-[22px] pb-6">
      {/* `items-end`, so the date column sits on the time's baseline rather
          than floating at the cap height of a number four times its size. */}
      <div className="flex items-end justify-between gap-3">
        {/* `tabular-nums` so the digits do not shuffle sideways every minute —
            the one thing a wall clock must never do. */}
        <p
          className="flex items-baseline gap-1.5 text-[56px] leading-none font-semibold tracking-[-0.035em] tabular-nums"
          style={{ color: LABEL.primary }}
        >
          {clock}
          {meridiem && (
            <span
              className="text-[15px] font-medium tracking-normal"
              style={{ color: LABEL.tertiary }}
            >
              {meridiem}
            </span>
          )}
        </p>

        {/* Two pixels, measured rather than guessed: `items-end` levels the two
            boxes' bottoms, and the descent a 56px line reserves below its
            baseline is a shade deeper than a 15px line's, which left the date
            sitting just under the digits it is meant to sit beside. */}
        <div className="flex flex-col items-end gap-0.5 pb-[2px]">
          {/* The accent names today — here, and again on the grid below. One
              fact wearing the colour twice, rather than two facts competing for
              it. */}
          <span className="text-[15px] font-semibold" style={{ color: "var(--accent)" }}>
            {now.toLocaleDateString([], { weekday: "long" })}
          </span>
          <span className="text-[15px]" style={{ color: LABEL.secondary }}>
            {now.toLocaleDateString([], { day: "numeric", month: "long" })}
          </span>
        </div>
      </div>

      {expanded && <ClockDetail now={now} />}
    </Widget>
  );
}

/** One end of the launch strip's row-length stepper. */
function Step({
  label,
  path,
  disabled,
  onClick,
}: {
  label: string;
  path: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="flex h-[22px] w-[22px] items-center justify-center rounded-[8px] transition-colors hover:bg-white/10 disabled:hover:bg-transparent focus-visible:outline-none"
      // Dimmed rather than hidden at the ends of the range: a control that
      // vanishes takes its neighbours with it and the row jumps sideways.
      style={{ color: disabled ? LABEL.tertiary : LABEL.secondary }}
    >
      <svg
        aria-hidden="true"
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      >
        <path d={path} />
      </svg>
    </button>
  );
}

/** One step of the month switcher. */
function MonthStep({
  label,
  back,
  onClick,
}: {
  label: string;
  back?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="flex h-7 w-7 items-center justify-center rounded-lg transition-colors hover:bg-white/10 focus-visible:outline-none"
      style={{ color: LABEL.secondary }}
    >
      <svg
        aria-hidden="true"
        width="14"
        height="14"
        viewBox="0 0 14 14"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d={back ? "M9 3 5 7l4 4" : "M5 3l4 4-4 4"} />
      </svg>
    </button>
  );
}

/**
 * What the clock opens to: the month, and nothing else.
 *
 * No week number, no progress bar, no count of the hours left. Those were
 * readings *about* the calendar rather than the calendar itself, and a month
 * grid is a thing you look at whole — anything set beside it is something the
 * eye has to step over first.
 */
function ClockDetail({ now }: { now: Date }) {
  /** How many months from this one the grid is showing. It needs no reset: the
   *  whole detail unmounts when the card is closed. */
  const [offset, setOffset] = useState(0);
  const month = new Date(now.getFullYear(), now.getMonth() + offset, 1);
  const days = monthGrid(month);

  return (
    <div className="mt-3.5">
      <More settings={false}>
        {/* Six rows always — see `monthGrid` — so paging does not resize the
            window under the pointer. */}
        <div className="flex flex-col gap-1.5">
          <div className="grid grid-cols-7 gap-1">
            {days.slice(0, 7).map((day) => (
              <span
                key={day.getDay()}
                className="text-center text-[11px]"
                style={{ color: LABEL.tertiary }}
              >
                {day.toLocaleDateString([], { weekday: "narrow" })}
              </span>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-1">
            {days.map((day) => {
              const inMonth = day.getMonth() === month.getMonth();
              // Today is marked only in its own month. Paging to a month with
              // nothing filled is the answer to "am I still looking at this
              // week" — and the month's own name, below, takes you back.
              const today = inMonth && sameDay(day, now);
              return (
                <span
                  key={day.toDateString()}
                  className="mx-auto flex h-[28px] w-[28px] items-center justify-center rounded-full text-[13px] font-medium tabular-nums"
                  style={
                    today
                      ? { background: "var(--accent)", color: "#ffffff" }
                      : { color: inMonth ? LABEL.secondary : LABEL.tertiary }
                  }
                >
                  {day.getDate()}
                </span>
              );
            })}
          </div>
        </div>

        {/* Under the grid rather than over it, where a calendar usually puts
            its name: the month you are looking at is the answer here, not the
            heading — you came for the dates. Its name is also the way back. */}
        {/* Inset from the card's edges rather than flush with them: the window's
            grip and resize corner both live in this band, and an arrow sharing
            a pixel with either is an arrow that sometimes moves the window. */}
        <div className="flex items-center justify-between px-7">
          <MonthStep label="Previous month" back onClick={() => setOffset((n) => n - 1)} />
          <button
            type="button"
            title={offset === 0 ? "This month" : "Back to this month"}
            onClick={() => setOffset(0)}
            className="rounded-lg px-2.5 py-1 text-[14px] font-medium transition-colors hover:bg-white/10 focus-visible:outline-none"
            style={{ color: offset === 0 ? LABEL.primary : LABEL.secondary }}
          >
            {month.toLocaleDateString([], { month: "long", year: "numeric" })}
          </button>
          <MonthStep label="Next month" onClick={() => setOffset((n) => n + 1)} />
        </div>
      </More>
    </div>
  );
}

function Meter({ label, pct }: { label: string; pct: number | null }) {
  return (
    <div className="flex items-center gap-3.5">
      <span className="w-[34px] shrink-0 text-[14px]" style={{ color: LABEL.secondary }}>
        {label}
      </span>
      <span
        className="relative h-1.5 min-w-0 flex-1 overflow-hidden rounded-full"
        style={{ background: "rgb(235 235 245 / 0.16)" }}
      >
        <span
          className="absolute inset-y-0 left-0 rounded-full transition-[width]"
          style={{ width: `${pct ?? 0}%`, background: meterColor(pct) }}
        />
      </span>
      {/* An unknown reading prints an em dash rather than 0: a meter that says
          zero while the probe is still coming up is a wrong answer, and "no
          answer yet" is a true one. */}
      <span
        className="w-10 shrink-0 text-right text-[15px] font-medium tabular-nums"
        style={{ color: LABEL.primary }}
      >
        {pct === null ? "—" : `${Math.round(pct)}%`}
      </span>
    </div>
  );
}

export function SystemCard({ expanded }: CardProps) {
  const [stats, setStats] = useState<Stats | null>(null);

  useEffect(() => {
    let live = true;
    const read = () =>
      getStats().then(
        (next) => live && setStats(next),
        (e) => console.error("flux: widget stats failed", e),
      );
    void read();
    const id = setInterval(read, STATS_MS);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, []);

  return (
    <Widget className="gap-4 px-6 pt-5 pb-[22px]">
      <Heading>System</Heading>
      <div className="flex flex-col gap-3.5">
        <Meter label="CPU" pct={stats?.cpu_pct ?? null} />
        <Meter label="RAM" pct={stats?.ram_pct ?? null} />
        <Meter label="SSD" pct={stats?.disk_pct ?? null} />
      </div>
      {/* A missing SSID is not an error and not offline — it is Ethernet, or a
          radio that has not answered yet — so the row simply does not appear. */}
      {stats?.wifi_ssid && (
        <p className="truncate text-[13px]" style={{ color: LABEL.tertiary }}>
          Wi-Fi · {stats.wifi_ssid}
        </p>
      )}

      {expanded && (
        <More>
          {/* The meters answer "is it full". These answer "how much is left",
              which is the only reason to have looked twice. */}
          <div className="flex flex-col gap-2.5">
            {stats ? (
              <>
                <Row
                  label="Memory"
                  value={`${formatGb(stats.ram_used_gb)} of ${formatGb(stats.ram_total_gb)} GB`}
                />
                <Row
                  label="Storage"
                  value={`${formatGb(stats.disk_free_gb)} GB free of ${formatGb(stats.disk_total_gb)}`}
                />
                <Row label="Uptime" value={formatSpan(stats.uptime_s)} />
              </>
            ) : (
              <Quiet>Reading the machine…</Quiet>
            )}
          </div>
        </More>
      )}
    </Widget>
  );
}

/**
 * The pinned apps, as a strip of icons and nothing else.
 *
 * No heading, no names, no counts. An app icon is already the thing the user
 * aims at — in the Start menu, on the taskbar, in this launcher's own grid —
 * and a name under each one only says a second time what the picture said, in
 * three words at a size nobody reads. What the text was really holding up was
 * the card's identity, and a row of app icons does not need to be introduced.
 *
 * A green dot under a tile means that app is running. It is the one thing the
 * strip can add to a picture the user already knows by heart, and it turns the
 * card from a list of shortcuts into something worth glancing at.
 *
 * **The plus is a mode, not a link.** Pressing it turns red, opens a list of
 * everything installed that is not already here, and puts a small remove badge
 * on every tile that is — one gesture for both halves of the same job, and no
 * trip to Settings for something the card can do itself. The strip opens fully
 * while that mode is on, because you cannot remove a pin you cannot see.
 */
export function LaunchCard({
  pins: saved,
  columns: savedColumns,
  vertical: savedVertical,
  expanded,
}: CardProps & { pins: string[]; columns: number; vertical: boolean }) {
  const [apps, setApps] = useState<AppEntry[] | null>(null);
  /** Every running app's executable, as its own full path. Kept whole rather
   *  than reduced to file names: a packaged app is matched on the package
   *  folder further up the path — see `isRunning`. */
  const [running, setRunning] = useState<readonly string[]>([]);
  const [usage, setUsage] = useState<Usage>({});
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState("");

  // The pins this card is drawing, and how densely. Both seeded from the config
  // the window read when it opened and then owned here, so a change shows the
  // instant it is made rather than at the next restart — the write to disk is a
  // separate errand.
  const [pins, setPins] = useState(saved);
  useEffect(() => setPins(saved), [saved]);
  const [columns, setColumns] = useState(savedColumns);
  // Mirrored in a ref because the stepper is a button you can hit twice before
  // React has re-rendered once: both handlers would close over the same count
  // and compute the same next value, so the second press would do nothing. The
  // ref is moved synchronously, so it is always what the last press decided.
  const columnsNow = useRef(savedColumns);
  useEffect(() => {
    columnsNow.current = savedColumns;
    setColumns(savedColumns);
  }, [savedColumns]);
  const [vertical, setVertical] = useState(savedVertical);
  useEffect(() => setVertical(savedVertical), [savedVertical]);

  useEffect(() => {
    let live = true;
    // Once per card lifetime rather than on a timer: this is a full Start Menu
    // scan, and the installed set does not change while you look at it.
    indexApps().then(
      (list) => live && setApps(list),
      (e) => {
        console.error("flux: widget app index failed", e);
        if (live) setApps([]);
      },
    );
    return () => {
      live = false;
    };
  }, []);

  // Which of them are up. Polled rather than pushed: Windows offers no event
  // for "any app started" that costs less than asking does.
  useEffect(() => {
    let live = true;
    const read = () =>
      getActiveApps().then(
        (list) => {
          if (!live) return;
          setRunning(list.map((app) => app.exe));
        },
        // A failed poll leaves the last answer standing: a dot five seconds
        // stale beats a card that blinks its state off and on.
        (e) => console.error("flux: widget running apps failed", e),
      );
    void read();
    const id = setInterval(read, RUNNING_MS);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, []);

  // Only when the list is actually opened, and again every time it is: a user
  // who never adds a pin never pays for this, and one who does gets an order
  // that reflects what they have launched since.
  useEffect(() => {
    if (!adding) return;
    let live = true;
    getUsage().then(
      (next) => live && setUsage(next),
      // Unranked is a worse list, not a broken one.
      (e) => console.error("flux: widget usage failed", e),
    );
    return () => {
      live = false;
    };
  }, [adding]);

  const tiles = useMemo(() => {
    if (!apps) return null;
    // Keyed on `path`, the way the overlay's grid does it: a pin stores what
    // the user pinned — for a Start Menu app that is the shortcut, not the
    // executable it resolves to — so matching on `target` left every .lnk pin
    // unresolved and showing its own path as its name.
    const byPath = new Map(apps.map((app) => [app.path, app]));
    return pins.map((pin) => ({ path: pin, entry: byPath.get(pin) ?? null }));
  }, [apps, pins]);

  // Everything installed that is not already on the strip, most-used first.
  //
  // Most-used rather than alphabetical because a widget window never takes
  // focus reliably: the search field below may or may not get a caret before
  // the card has been clicked, so the list has to be useful without one.
  // Alphabetical underneath, which is what the ties fall back to —
  // `rankByFrecency` keeps the order it was given.
  const choices = useMemo(() => {
    if (!apps) return null;
    const already = new Set(pins);
    const free = apps
      .filter((app) => !already.has(app.path))
      .sort((a, b) => a.name.localeCompare(b.name));
    // The same pair the launcher's own search runs on. An empty box scores
    // everything zero and keeps the order it was given, so the ranking below
    // is pure usage until the moment something is typed.
    return rankByFrecency(
      fuzzyScored(query, free, (app) => app.name),
      (app) => app.path,
      usage,
      Date.now(),
    );
  }, [apps, pins, usage, query]);

  const launch = (path: string) => {
    void recordLaunch(path).catch(() => {});
    launchApp(path).catch((e) => console.error("flux: widget launch failed", e));
  };

  /** Pins an app or unpins one, on screen first and on disk after. */
  const pin = (path: string, pinned: boolean) => {
    const before = pins;
    setPins(pinned ? [...pins, path] : pins.filter((p) => p !== path));
    setPin(path, pinned).catch((e) => {
      console.error("flux: pin change failed", e);
      // Put the strip back rather than leave it showing something the config
      // does not say.
      setPins(before);
    });
  };

  /** Turns the strip on its side, and writes that down. */
  const turn = () => {
    const next = !vertical;
    setVertical(next);
    setLaunchVertical(next).catch((e) => {
      console.error("flux: strip orientation failed", e);
      setVertical(!next);
    });
  };

  /** Widens or narrows the row by one, within what the strip can draw. */
  const setRow = (step: number) => {
    const before = columnsNow.current;
    const next = Math.min(COLUMNS_MAX, Math.max(COLUMNS_MIN, before + step));
    if (next === before) return;

    columnsNow.current = next;
    setColumns(next);
    setLaunchColumns(next).catch((e) => {
      console.error("flux: row length failed", e);
      columnsNow.current = before;
      setColumns(before);
    });
  };

  // The tile is what is left of the card's width once the row has been divided
  // — see `tileSize`. Everything drawn inside one is a fraction of it, so a
  // dense row is a smaller strip rather than a clipped one.
  const size = tileSize(columns, CARD_WIDTH - CARD_PAD * 2, TILE_GAP, TILE_MAX);
  const radius = Math.round(size * 0.29);
  const glyph = Math.round(size * 0.58);
  // The remove badge scales too, with a floor: at eight across, a fixed 16px
  // badge covered most of the icon it sat on, and below about twelve pixels
  // there is nothing left to aim at.
  const badge = Math.max(12, Math.round(size * 0.3));

  // One row closed — the plus takes the last place in it — and every pin open.
  // A pinned list runs to a dozen on a machine in daily use, and three rows of
  // icons sitting on the desktop is a launcher, not furniture.
  //
  // The cells exist before the index answers, so the strip opens at its real
  // size instead of growing a row under the pointer a moment later.
  const cells = tiles ?? pins.map((path) => ({ path, entry: null as AppEntry | null }));
  const shown = expanded || adding ? cells : cells.slice(0, Math.max(1, columns - 1));

  return (
    // One tile across when it stands up, the full column when it lies down.
    // This is the only card that is not the standard width, and it says so
    // itself: the orientation is state that lives here, so a window deriving
    // the same thing from its own copy of the config would be a beat behind
    // every time the toggle is pressed — which is exactly what left a standing
    // strip painted across a 360px card.
    <Widget className="gap-2 p-4" width={vertical ? "max-content" : CARD_WIDTH}>
      {/* One axis or the other, from the same two numbers: `columns` is how many
          tiles fit along the strip before it wraps, and the tile is the same
          size either way — so turning the strip is turning it, not redrawing
          it. `gridAutoFlow: column` is what makes a vertical strip fill
          downwards first and only then start a second column. */}
      <div
        className="grid"
        style={
          vertical
            ? {
                gridTemplateRows: `repeat(${columns}, ${size}px)`,
                gridAutoFlow: "column",
                gridAutoColumns: `${size}px`,
                gap: TILE_GAP,
              }
            : { gridTemplateColumns: `repeat(${columns}, ${size}px)`, gap: TILE_GAP }
        }
      >
        {shown.map((tile) => {
          const name = tile.entry?.name ?? tile.path;
          // Matched on what actually runs: a `.lnk` pin resolves to the
          // executable behind it, and a packaged one to the folder Windows
          // installed it in. The pin's own path is the fallback for an app the
          // index has not resolved yet.
          const live = isRunning(tile.entry?.target ?? tile.path, running);
          return (
            <div key={tile.path} className="flex justify-center">
              <span className="relative">
                <button
                  type="button"
                  // The name is gone from the card but not from the app: it is
                  // the tooltip, and — now that the icon is the only thing
                  // drawn — the whole of this control's accessible name.
                  title={name}
                  aria-label={name}
                  // Inert while the badges are up. A tile in that mode is a
                  // thing you are deciding about, and launching it by accident
                  // is the one outcome nobody wanted.
                  onClick={adding ? undefined : () => launch(tile.path)}
                  className={`flex items-center justify-center transition focus-visible:outline-none ${
                    adding ? "cursor-default" : "active:scale-95"
                  }`}
                  style={{
                    width: size,
                    height: size,
                    borderRadius: radius,
                    background: "linear-gradient(160deg, #3b3b40, #232327)",
                  }}
                >
                  {/* An unresolved pin — the index is still loading, or the app
                      has been uninstalled — draws an empty tile rather than a
                      letter taken off a file path, which would be a guess
                      wearing the confidence of a label. */}
                  {tile.entry && (
                    <AppIcon name={tile.entry.name} icon={tile.entry.icon} size={glyph} />
                  )}
                </button>

                {/* A sibling of the tile, not a child: a button inside a button
                    is not markup a browser will keep. */}
                {adding && (
                  <button
                    type="button"
                    title={`Remove ${name}`}
                    aria-label={`Remove ${name}`}
                    onClick={() => pin(tile.path, false)}
                    // Inside the tile's corner, not hanging off it: with the
                    // card's padding this tight there is no room outside a tile
                    // for a badge to sit in, and one that hung over the edge
                    // collided with the window's own drag grip.
                    className="absolute top-0.5 right-0.5 flex items-center justify-center rounded-full focus-visible:outline-none"
                    style={{
                      width: badge,
                      height: badge,
                      background: "rgb(28 28 30 / 0.96)",
                      border: "1px solid rgb(235 235 245 / 0.28)",
                      color: LABEL.primary,
                    }}
                  >
                    <svg
                      aria-hidden="true"
                      width={Math.round(badge * 0.45)}
                      height={Math.round(badge * 0.45)}
                      viewBox="0 0 8 8"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                    >
                      <path d="M1 1l6 6M7 1l-6 6" />
                    </svg>
                  </button>
                )}

                {/* Hung below the tile rather than stacked under it, so it
                    takes no height of its own: the row's height is the tile's,
                    and the dot lives in the card's bottom padding. */}
                <span
                  aria-hidden="true"
                  className="absolute -bottom-2 left-1/2 h-[5px] w-[5px] -translate-x-1/2 rounded-full transition-colors"
                  style={{ background: live ? RUNNING_DOT : "transparent" }}
                />
              </span>
            </div>
          );
        })}

        {/* The plus, last, where a new thing goes. It fills red and turns a
            quarter turn while the list is open: the same colour the remove
            badges are for, so the card says in one glance that it is in the
            mode where things come and go. */}
        <div className="flex justify-center">
          <button
            type="button"
            title={adding ? "Done" : "Add a pin"}
            aria-label={adding ? "Done" : "Add a pin"}
            aria-expanded={adding}
            onClick={() => {
              setQuery("");
              setAdding((on) => !on);
            }}
            className={`flex items-center justify-center border transition active:scale-95 focus-visible:outline-none ${
              adding ? "border-solid" : "border-dashed hover:bg-white/5"
            }`}
            style={{
              width: size,
              height: size,
              borderRadius: radius,
              borderColor: adding ? ALERT : "rgb(235 235 245 / 0.2)",
              background: adding ? ALERT : "transparent",
              color: adding ? "#ffffff" : LABEL.tertiary,
            }}
          >
            <svg
              aria-hidden="true"
              width={Math.round(size * 0.35)}
              height={Math.round(size * 0.35)}
              viewBox="0 0 18 18"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              className="transition-transform duration-200"
              style={{ transform: adding ? "rotate(45deg)" : "none" }}
            >
              <path d="M9 3.5v11M3.5 9h11" />
            </svg>
          </button>
        </div>
      </div>

      {/* Everything installed, one row each. Names here and nowhere else on the
          card: a picture is enough to recognise an app you chose, and not
          enough to find one among two hundred you have not. */}
      {adding && (
        // Held to the card's own width whatever the strip is doing: a vertical
        // strip is about ninety pixels across, and a search field that had to
        // fit inside that would be a search field for one word.
        <div className="flex flex-col gap-2" style={{ width: CARD_WIDTH - CARD_PAD * 2 }}>
          {/* A widget window is built unfocused, so whether this takes a
                caret before the card has been clicked is the OS's call; every
                app installed is still reachable by scrolling if it does not. */}
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search apps"
            aria-label="Search installed apps"
            autoFocus
            spellCheck={false}
            // The widget layer sets `user-select: none` on everything, which
            // a text field is the one exception to.
            className="w-full select-text rounded-[12px] px-3 py-2 text-[13px] outline-none placeholder:text-[rgb(235_235_245_/_0.3)]"
            style={{ background: "rgb(235 235 245 / 0.08)", color: LABEL.primary }}
          />

          <div className="flex items-center justify-between gap-2">
            {/* How many tiles a row holds. Two buttons and a number rather than
                a text field: there are six legal values, a spinner draws its
                own arrows that no dark theme has ever suited, and a stepper
                needs no caret — which matters in a window that may never take
                the keyboard. It sits beside the search rather than in Settings
                because one more app across is a thing you try while looking at
                the strip, not a thing you plan. */}
            <div
              className="flex shrink-0 items-center gap-0.5 rounded-[12px] p-1"
              style={{ background: "rgb(235 235 245 / 0.08)" }}
            >
              <Step
                label="Fewer apps per row"
                path="M3.5 8h9"
                disabled={columns <= COLUMNS_MIN}
                onClick={() => setRow(-1)}
              />
              <span
                aria-live="polite"
                className="w-[15px] text-center text-[13px] font-medium tabular-nums"
                style={{ color: LABEL.primary }}
              >
                {columns}
              </span>
              <Step
                label="More apps per row"
                path="M8 3.5v9M3.5 8h9"
                disabled={columns >= COLUMNS_MAX}
                onClick={() => setRow(1)}
              />
              <span
                className="pr-1.5 pl-1 text-[11px] whitespace-nowrap"
                style={{ color: LABEL.tertiary }}
              >
                {vertical ? "per column" : "per row"}
              </span>
            </div>

            {/* The turn. Two dots and a bar in the axis the strip would take,
                so the button is a picture of what pressing it does rather than
                a word for it. */}
            <button
              type="button"
              title={vertical ? "Lay the strip across" : "Stand the strip up"}
              aria-label={vertical ? "Lay the strip across" : "Stand the strip up"}
              aria-pressed={vertical}
              onClick={turn}
              className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-[12px] transition-colors hover:bg-white/10"
              style={{ background: "rgb(235 235 245 / 0.08)", color: LABEL.secondary }}
            >
              <svg
                aria-hidden="true"
                width="16"
                height="16"
                viewBox="0 0 16 16"
                fill="currentColor"
                className="transition-transform duration-200"
                style={{ transform: vertical ? "rotate(90deg)" : "none" }}
              >
                <rect x="1.5" y="6" width="4" height="4" rx="1.2" />
                <rect x="7" y="6" width="4" height="4" rx="1.2" />
                <rect x="12.5" y="6" width="2" height="4" rx="1" opacity="0.5" />
              </svg>
            </button>
          </div>

          {/* Stops short of the card's foot for the same reason the tiles do:
              the window's grip and resize corner live down there, and a list
              row sharing a pixel with either is a row that sometimes drags the
              window instead of pinning what you clicked. */}
          <div
            className="flux-scroll mb-4 flex max-h-[210px] flex-col overflow-y-auto rounded-[16px] p-1"
            style={{ background: "rgb(235 235 245 / 0.06)" }}
          >
            {choices === null ? (
              <Quiet>Reading your apps…</Quiet>
            ) : choices.length === 0 ? (
              <Quiet>
                {query.trim() ? "No app by that name." : "Everything installed is already here."}
              </Quiet>
            ) : (
              choices.map((app) => (
                <button
                  key={app.path}
                  type="button"
                  onClick={() => pin(app.path, true)}
                  className="flex items-center gap-2.5 rounded-[10px] px-2 py-1.5 text-left transition-colors hover:bg-white/8 focus-visible:outline-none"
                >
                  <AppIcon name={app.name} icon={app.icon} size={22} />
                  <span
                    className="min-w-0 flex-1 truncate text-[13px]"
                    style={{ color: LABEL.secondary }}
                  >
                    {app.name}
                  </span>
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </Widget>
  );
}

export function RecentCard({ expanded }: CardProps) {
  const [files, setFiles] = useState<RecentFile[] | null>(null);

  useEffect(() => {
    let live = true;
    const read = () =>
      getRecentFiles().then(
        (list) => live && setFiles(list.slice(0, FULL)),
        (e) => {
          console.error("flux: widget recents failed", e);
          if (live) setFiles([]);
        },
      );
    void read();
    const id = setInterval(read, FILES_MS);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, []);

  const shown = files && (expanded ? files : files.slice(0, GLANCE));

  return (
    <Widget className="gap-3.5 px-6 pt-5 pb-2.5">
      <Heading>Recent</Heading>
      {shown === null ? (
        <Quiet>Looking…</Quiet>
      ) : shown.length === 0 ? (
        <Quiet>Nothing opened recently.</Quiet>
      ) : (
        <div className="flex flex-col">
          {shown.map((file, index) => (
            <div key={file.path} className="flex flex-col">
              {/* The separator starts past the icon rather than spanning the
                  card, which is what makes a list read as one block of rows
                  instead of a stack of cells. It sits between rows only. */}
              {index > 0 && (
                <span
                  aria-hidden="true"
                  className="ml-[43px] h-px"
                  style={{ background: HAIRLINE }}
                />
              )}
              <button
                type="button"
                title={file.path}
                onClick={() =>
                  openPath(file.path).catch((e) => console.error("flux: widget open failed", e))
                }
                className="flex items-center gap-[13px] py-3 text-left focus-visible:outline-none"
              >
                <AppIcon name={file.name} icon={file.icon} size={30} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[15px]" style={{ color: LABEL.primary }}>
                    {file.name}
                  </span>
                  {/* Which of the three files called `invoice.pdf` this is —
                      worth a line only once the card has been opened. */}
                  {expanded && folderOf(file.path) && (
                    <span className="truncate text-[12px]" style={{ color: LABEL.tertiary }}>
                      {folderOf(file.path)}
                    </span>
                  )}
                </span>
                <span
                  className="shrink-0 text-[13px] tabular-nums"
                  style={{ color: LABEL.tertiary }}
                >
                  {since(file.last_used_ms)}
                </span>
              </button>
            </div>
          ))}
        </div>
      )}

      {expanded && (
        <div className="pb-2.5">
          <More>
            <Quiet>Opened from this machine's own recent list.</Quiet>
          </More>
        </div>
      )}
    </Widget>
  );
}

/**
 * Open-Meteo's weather codes, folded to the handful of states worth drawing.
 *
 * The full table has 28 entries that differ in ways a 300px card cannot show —
 * "light drizzle" and "moderate drizzle" are the same picture — so they collapse
 * to what changes what you would do: is it wet, is it frozen, is it violent.
 *
 * Each state carries a stroke-drawn icon rather than a glyph, so it scales and
 * recolours with the rest of the card.
 */
const SKY: Array<{ codes: number[]; text: string; path: string }> = [
  {
    codes: [0, 1],
    text: "Clear",
    path: "M12 3.2v2M12 19v1.8M4.6 12H2.8M21.2 12h-1.8M6.5 6.5 5.2 5.2M18.8 18.8l-1.3-1.3M17.5 6.5l1.3-1.3M5.2 18.8l1.3-1.3",
  },
  {
    codes: [2],
    text: "Partly cloudy",
    path: "M8 15.5a3.5 3.5 0 0 1 .3-7 5 5 0 0 1 9.4 1.6 3.2 3.2 0 0 1-.2 5.4",
  },
  {
    codes: [3],
    text: "Cloudy",
    path: "M7 18a4 4 0 0 1 .4-8 5.5 5.5 0 0 1 10.5 1.6A3.5 3.5 0 0 1 17.5 18Z",
  },
  { codes: [45, 48], text: "Fog", path: "M4 10h16M4 14h16M6 18h12" },
  {
    codes: [51, 53, 55, 56, 57],
    text: "Drizzle",
    path: "M7 15a4 4 0 0 1 .4-8 5.5 5.5 0 0 1 10.5 1.6A3.5 3.5 0 0 1 17.5 15M9 18v1.5M15 18v1.5",
  },
  {
    codes: [61, 63, 65, 66, 67, 80, 81, 82],
    text: "Rain",
    path: "M7 14a4 4 0 0 1 .4-8 5.5 5.5 0 0 1 10.5 1.6A3.5 3.5 0 0 1 17.5 14M8.5 17l-1 3M12 17l-1 3M15.5 17l-1 3",
  },
  {
    codes: [71, 73, 75, 77, 85, 86],
    text: "Snow",
    path: "M7 14a4 4 0 0 1 .4-8 5.5 5.5 0 0 1 10.5 1.6A3.5 3.5 0 0 1 17.5 14M9 18v.01M12 19.5v.01M15 18v.01",
  },
  {
    codes: [95, 96, 99],
    text: "Storm",
    path: "M7 14a4 4 0 0 1 .4-8 5.5 5.5 0 0 1 10.5 1.6A3.5 3.5 0 0 1 17.5 14M13 16l-3 4h4l-3 4",
  },
];

const sky = (code: number | null) => {
  if (code === null) return { text: "—", path: "M4 12h16" };
  const hit = SKY.find((state) => state.codes.includes(code));
  return hit ? { text: hit.text, path: hit.path } : { text: "Unsettled", path: "M4 12h16" };
};

/** One column of the expanded card's forecast strip. */
interface Hour {
  /** The API's own local timestamp, kept as it came so the label needs no
   *  timezone of ours to be right about the city it describes. */
  at: string;
  tempC: number;
}

interface Weather {
  place: string;
  tempC: number;
  code: number;
  highC: number;
  lowC: number;
  feelsC: number;
  windKph: number;
  humidityPct: number;
  hours: Hour[];
}

/**
 * Weather for the place named in Settings.
 *
 * Open-Meteo, which needs no API key and no account — the alternative is asking
 * the user to register with a weather company to see whether it is raining.
 *
 * The place is geocoded on every card start rather than cached in the config:
 * it is one request per launch against a free endpoint, and a cache would be a
 * second copy of the answer that goes stale when the user edits the name.
 *
 * Everything the expanded card needs comes down in the same request as the
 * collapsed one. A second request on open would put a spinner inside a gesture
 * that is meant to feel like turning something over in your hand.
 */
export function WeatherCard({ place, expanded }: CardProps & { place: string }) {
  const [weather, setWeather] = useState<Weather | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!place.trim()) return;
    let live = true;

    const read = async () => {
      try {
        const found = await fetch(
          `https://geocoding-api.open-meteo.com/v1/search?count=1&name=${encodeURIComponent(place)}`,
        ).then((r) => r.json());
        const spot = found?.results?.[0];
        if (!spot) throw new Error(`no place called ${place}`);

        const data = await fetch(
          `https://api.open-meteo.com/v1/forecast?latitude=${spot.latitude}&longitude=${spot.longitude}` +
            `&current=temperature_2m,weather_code,apparent_temperature,wind_speed_10m,relative_humidity_2m` +
            `&hourly=temperature_2m&daily=temperature_2m_max,temperature_2m_min&timezone=auto`,
        ).then((r) => r.json());

        if (!live) return;
        setWeather({
          place: spot.name,
          tempC: data.current.temperature_2m,
          code: data.current.weather_code,
          highC: data.daily.temperature_2m_max[0],
          lowC: data.daily.temperature_2m_min[0],
          feelsC: data.current.apparent_temperature,
          windKph: data.current.wind_speed_10m,
          humidityPct: data.current.relative_humidity_2m,
          hours: nextHours(data),
        });
        setError(null);
      } catch (e) {
        console.error("flux: weather failed", e);
        // The last good reading stays on screen: an hour-old temperature is
        // more use than an error where the temperature used to be.
        if (live && !weather) setError("Weather unavailable.");
      }
    };

    void read();
    const id = setInterval(read, WEATHER_MS);
    return () => {
      live = false;
      clearInterval(id);
    };
    // `weather` is read inside only to decide whether to overwrite a good
    // reading with an error, and adding it here would restart the timer on
    // every successful poll.
  }, [place]);

  if (!place.trim()) {
    return (
      <Widget className="gap-2 px-6 py-5">
        <Heading>Weather</Heading>
        <Quiet>Set a location in Settings.</Quiet>
        {expanded && (
          <div className="mt-1">
            <More>
              <Quiet>A city name is all it needs — no account, no API key.</Quiet>
            </More>
          </div>
        )}
      </Widget>
    );
  }

  const state = sky(weather?.code ?? null);

  return (
    <Widget className="gap-2 px-6 py-5">
      {!weather ? (
        <>
          <Heading>Weather</Heading>
          <Quiet>{error ?? "Checking the sky…"}</Quiet>
        </>
      ) : (
        <>
          <div className="flex items-center gap-4">
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="rgb(235 235 245 / 0.85)"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="h-[34px] w-[34px] shrink-0"
            >
              {weather.code <= 1 && <circle cx="12" cy="12" r="4.2" />}
              <path d={state.path} />
            </svg>

            <div className="flex min-w-0 flex-1 flex-col gap-px">
              <p
                className="text-[30px] font-semibold tracking-[-0.02em] tabular-nums"
                style={{ color: LABEL.primary }}
              >
                {Math.round(weather.tempC)}°
              </p>
              <p className="truncate text-[14px]" style={{ color: LABEL.secondary }}>
                {state.text} · {weather.place}
              </p>
            </div>

            <div
              className="flex shrink-0 flex-col items-end gap-[3px] text-[14px] tabular-nums"
              style={{ color: LABEL.secondary }}
            >
              <span>H {Math.round(weather.highC)}°</span>
              <span>L {Math.round(weather.lowC)}°</span>
            </div>
          </div>

          {expanded && (
            <div className="mt-2">
              <More>
                {weather.hours.length > 0 && (
                  <div className="flex justify-between gap-1">
                    {weather.hours.map((hour) => (
                      <div key={hour.at} className="flex flex-col items-center gap-1.5">
                        <span className="text-[11px]" style={{ color: LABEL.tertiary }}>
                          {hourLabel(hour.at)}
                        </span>
                        <span
                          className="text-[14px] font-medium tabular-nums"
                          style={{ color: LABEL.primary }}
                        >
                          {Math.round(hour.tempC)}°
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                <div className="flex flex-col gap-2.5">
                  <Row label="Feels like" value={`${Math.round(weather.feelsC)}°`} />
                  <Row label="Wind" value={`${Math.round(weather.windKph)} km/h`} />
                  <Row label="Humidity" value={`${Math.round(weather.humidityPct)}%`} />
                </div>
              </More>
            </div>
          )}
        </>
      )}
    </Widget>
  );
}

/**
 * The next few hours out of an Open-Meteo response.
 *
 * The hourly series starts at midnight *of the place being asked about*, so the
 * present has to be found in it rather than assumed. It is found by matching
 * the current reading's own timestamp — both are written in the location's
 * local time, so no timezone of ours enters the arithmetic and a card pointed
 * at another continent stays right.
 */
function nextHours(data: {
  current?: { time?: string };
  hourly?: { time?: string[]; temperature_2m?: number[] };
}): Hour[] {
  const times = data.hourly?.time ?? [];
  const temps = data.hourly?.temperature_2m ?? [];
  const now = data.current?.time;
  if (!now) return [];

  // To the hour: `current.time` carries minutes and the series does not.
  const thisHour = now.slice(0, 13);
  const start = times.findIndex((t) => t.slice(0, 13) === thisHour);
  if (start < 0) return [];

  return times
    .slice(start + 1, start + 1 + FORECAST_HOURS)
    .map((at, i) => ({ at, tempC: temps[start + 1 + i] }))
    .filter((hour) => typeof hour.tempC === "number");
}
