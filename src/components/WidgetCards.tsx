import { useEffect, useMemo, useState, type ReactNode } from "react";

import AppIcon from "./AppIcon";
import {
  getRecentFiles,
  getStats,
  indexApps,
  launchApp,
  openPath,
  recordLaunch,
  type AppEntry,
  type RecentFile,
  type Stats,
} from "../lib/commands";

/**
 * The cards the desktop widget panel can draw.
 *
 * Every card is self-contained: it owns its own polling, its own failure state
 * and its own empty state, and none of them take props beyond what the config
 * says. The panel is a list of them and nothing more, which is what lets the
 * order and the selection live in the config as plain strings.
 *
 * They share one rule the overlay's panels do not: nothing here is a loading
 * spinner and nothing here is an alert. This layer is on screen while the user
 * is doing something else, so a card with no answer yet says so quietly and
 * waits — a widget that flashes for attention is a notification, and
 * notifications are not what the desktop is for.
 *
 * **The visual language is deliberately not the overlay's.** The overlay is a
 * dark instrument with hairline borders and three cool-grey text tiers; these
 * are furniture on the user's wallpaper, so they follow the platform-widget
 * convention instead: a translucent material with no border at all, corners at
 * 26px, and the three neutral label tiers below. The one thing carried over is
 * the accent — `--accent`, on exactly one word.
 */

/** Meters and the clock share this: two seconds is under human patience for a
 *  number that changes, and far enough apart to stay off the CPU it measures. */
const STATS_MS = 2000;
const CLOCK_MS = 1000;
/** The weather moves in tens of minutes, so asking more often than that is
 *  someone else's bandwidth spent on nothing. */
const WEATHER_MS = 15 * 60 * 1000;
/** Recent files and the launch strip are read once per panel lifetime and then
 *  on this cadence; both are disk work, and neither changes second to second. */
const FILES_MS = 60 * 1000;

const CAUTION_PCT = 70;
const WARNING_PCT = 85;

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

/** The surface every card draws for itself. No border: the material and the
 *  shadow do the separating, which is what keeps five of these from reading as
 *  five boxes. */
const MATERIAL = {
  background: "rgb(28 28 30 / 0.72)",
  backdropFilter: "blur(28px)",
  borderRadius: "26px",
  boxShadow: "0 12px 34px rgb(0 0 0 / 0.34)",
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

/** The material, as a component, so no card can drift from the recipe. */
function Widget({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div className={`flex flex-col ${className}`} style={MATERIAL}>
      {children}
    </div>
  );
}

export function ClockCard() {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), CLOCK_MS);
    return () => clearInterval(id);
  }, []);

  return (
    <Widget className="gap-0.5 px-6 pt-[22px] pb-6">
      {/* The accent's only appearance in the whole panel. */}
      <p className="text-[15px] font-semibold" style={{ color: "var(--accent)" }}>
        {now.toLocaleDateString([], { weekday: "long" })}
      </p>
      {/* `tabular-nums` so the digits do not shuffle sideways every minute —
          the one thing a wall clock must never do. */}
      <p
        className="text-[52px] leading-[1.04] font-semibold tracking-[-0.03em] tabular-nums"
        style={{ color: LABEL.primary }}
      >
        {now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }).replace(/\s?[AP]M$/i, "")}
      </p>
      <p className="text-[15px]" style={{ color: LABEL.secondary }}>
        {now.toLocaleDateString([], { day: "numeric", month: "long" })}
      </p>
    </Widget>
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

export function SystemCard() {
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
    </Widget>
  );
}

/**
 * The pinned apps, as a strip you can click.
 *
 * It reads the same `pins` the overlay's grid does, so pinning something in the
 * launcher puts it here too — one list, two places to reach it, and no second
 * thing to curate.
 */
export function LaunchCard({ pins }: { pins: string[] }) {
  const [apps, setApps] = useState<AppEntry[] | null>(null);

  useEffect(() => {
    let live = true;
    // Once per panel lifetime rather than on a timer: this is a full Start Menu
    // scan, and the pinned list only changes when the user changes it.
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

  const tiles = useMemo(() => {
    if (!apps) return null;
    // Keyed on `path`, the way the overlay's grid does it: a pin stores what
    // the user pinned — for a Start Menu app that is the shortcut, not the
    // executable it resolves to — so matching on `target` left every .lnk pin
    // unresolved and showing its own path as its name.
    const byPath = new Map(apps.map((app) => [app.path, app]));
    return pins.map((pin) => ({ path: pin, entry: byPath.get(pin) ?? null }));
  }, [apps, pins]);

  const launch = (path: string) => {
    void recordLaunch(path).catch(() => {});
    launchApp(path).catch((e) => console.error("flux: widget launch failed", e));
  };

  return (
    <Widget className="gap-4 px-6 pt-5 pb-[22px]">
      <Heading>Launch</Heading>
      {tiles === null ? (
        <Quiet>Reading your apps…</Quiet>
      ) : tiles.length === 0 ? (
        <Quiet>Pin an app in Flux and it shows up here.</Quiet>
      ) : (
        <div className="grid grid-cols-4 gap-4">
          {tiles.map((tile) => (
            <button
              key={tile.path}
              type="button"
              // The name is the accessible name and the tooltip; the strip is
              // aimed at by icon, the way the pinned grid is.
              title={tile.entry?.name ?? tile.path}
              aria-label={tile.entry?.name ?? tile.path}
              onClick={() => launch(tile.path)}
              className="flex flex-col items-center gap-[7px] focus-visible:outline-none"
            >
              <span
                className="flex h-[52px] w-[52px] items-center justify-center rounded-[15px] transition active:scale-95"
                style={{ background: "linear-gradient(160deg, #3b3b40, #232327)" }}
              >
                <AppIcon name={tile.entry?.name ?? tile.path} icon={tile.entry?.icon ?? null} size={30} />
              </span>
              <span className="max-w-full truncate text-[11px]" style={{ color: LABEL.secondary }}>
                {tile.entry?.name ?? tile.path}
              </span>
            </button>
          ))}
        </div>
      )}
    </Widget>
  );
}

export function RecentCard() {
  const [files, setFiles] = useState<RecentFile[] | null>(null);

  useEffect(() => {
    let live = true;
    const read = () =>
      getRecentFiles().then(
        (list) => live && setFiles(list.slice(0, 4)),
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

  return (
    <Widget className="gap-3.5 px-6 pt-5 pb-2.5">
      <Heading>Recent</Heading>
      {files === null ? (
        <Quiet>Looking…</Quiet>
      ) : files.length === 0 ? (
        <Quiet>Nothing opened recently.</Quiet>
      ) : (
        <div className="flex flex-col">
          {files.map((file, index) => (
            <div key={file.path} className="flex flex-col">
              {/* The separator starts past the icon rather than spanning the
                  card, which is what makes a list read as one block of rows
                  instead of a stack of cells. It sits between rows only. */}
              {index > 0 && (
                <span
                  aria-hidden="true"
                  className="ml-[43px] h-px"
                  style={{ background: "rgb(84 84 88 / 0.36)" }}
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
                <span
                  className="min-w-0 flex-1 truncate text-[15px]"
                  style={{ color: LABEL.primary }}
                >
                  {file.name}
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
  { codes: [2], text: "Partly cloudy", path: "M8 15.5a3.5 3.5 0 0 1 .3-7 5 5 0 0 1 9.4 1.6 3.2 3.2 0 0 1-.2 5.4" },
  { codes: [3], text: "Cloudy", path: "M7 18a4 4 0 0 1 .4-8 5.5 5.5 0 0 1 10.5 1.6A3.5 3.5 0 0 1 17.5 18Z" },
  { codes: [45, 48], text: "Fog", path: "M4 10h16M4 14h16M6 18h12" },
  { codes: [51, 53, 55, 56, 57], text: "Drizzle", path: "M7 15a4 4 0 0 1 .4-8 5.5 5.5 0 0 1 10.5 1.6A3.5 3.5 0 0 1 17.5 15M9 18v1.5M15 18v1.5" },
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
  { codes: [95, 96, 99], text: "Storm", path: "M7 14a4 4 0 0 1 .4-8 5.5 5.5 0 0 1 10.5 1.6A3.5 3.5 0 0 1 17.5 14M13 16l-3 4h4l-3 4" },
];

const sky = (code: number | null) => {
  if (code === null) return { text: "—", path: "M4 12h16" };
  const hit = SKY.find((state) => state.codes.includes(code));
  return hit ? { text: hit.text, path: hit.path } : { text: "Unsettled", path: "M4 12h16" };
};

interface Weather {
  place: string;
  tempC: number;
  code: number;
  highC: number;
  lowC: number;
}

/**
 * Weather for the place named in Settings.
 *
 * Open-Meteo, which needs no API key and no account — the alternative is asking
 * the user to register with a weather company to see whether it is raining.
 *
 * The place is geocoded on every panel start rather than cached in the config:
 * it is one request per launch against a free endpoint, and a cache would be a
 * second copy of the answer that goes stale when the user edits the name.
 */
export function WeatherCard({ place }: { place: string }) {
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
            `&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min&timezone=auto`,
        ).then((r) => r.json());

        if (!live) return;
        setWeather({
          place: spot.name,
          tempC: data.current.temperature_2m,
          code: data.current.weather_code,
          highC: data.daily.temperature_2m_max[0],
          lowC: data.daily.temperature_2m_min[0],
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
      )}
    </Widget>
  );
}
