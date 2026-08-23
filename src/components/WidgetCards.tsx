import { useEffect, useMemo, useState } from "react";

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
 * They share one rule that the overlay's panels do not: nothing here is a
 * loading spinner and nothing here is an alert. This layer is on screen when
 * the user is doing something else, so a card with no answer yet says so
 * quietly and waits — a widget that flashes for attention is a notification,
 * and notifications are not what the desktop is for.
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

const meterColor = (pct: number | null) => {
  if (pct === null) return "var(--text-tertiary)";
  if (pct >= WARNING_PCT) return "var(--warning)";
  if (pct >= CAUTION_PCT) return "var(--caution)";
  return "var(--nominal)";
};

/** A card's heading. Quiet by design — the content is the point, and five of
 *  these stacked at full volume would be a dashboard. */
function Heading({ children }: { children: string }) {
  return (
    <p className="mb-2 text-[11px] font-semibold tracking-wide text-[var(--text-tertiary)]">
      {children}
    </p>
  );
}

/** What a card says when it has nothing yet, or nothing at all. */
function Quiet({ children }: { children: string }) {
  return <p className="text-xs text-[var(--text-tertiary)]">{children}</p>;
}

export function ClockCard() {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), CLOCK_MS);
    return () => clearInterval(id);
  }, []);

  return (
    <div>
      {/* `tabular-nums` so the digits do not shuffle sideways every minute —
          the one thing a wall clock must never do. */}
      <p className="text-[40px] leading-none font-semibold tabular-nums text-[var(--text-primary)]">
        {now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
      </p>
      <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
        {now.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })}
      </p>
    </div>
  );
}

function Meter({ label, pct }: { label: string; pct: number | null }) {
  return (
    <div className="flex items-center gap-2.5">
      <span className="w-8 shrink-0 text-[11px] text-[var(--text-tertiary)]">{label}</span>
      <span className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-white/10">
        <span
          className="block h-full rounded-full transition-[width]"
          style={{ width: `${pct ?? 0}%`, background: meterColor(pct) }}
        />
      </span>
      {/* An unknown reading prints an em dash rather than 0: a meter that says
          zero while the probe is still coming up is a wrong answer, and "no
          answer yet" is a true one. */}
      <span className="w-8 shrink-0 text-right text-[11px] tabular-nums text-[var(--text-secondary)]">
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
    <div>
      <Heading>System</Heading>
      <div className="flex flex-col gap-2">
        <Meter label="CPU" pct={stats?.cpu_pct ?? null} />
        <Meter label="RAM" pct={stats?.ram_pct ?? null} />
        <Meter label="SSD" pct={stats?.disk_pct ?? null} />
      </div>
      {/* A missing SSID is not an error and not offline — it is Ethernet, or a
          radio that has not answered yet — so the row simply does not appear. */}
      {stats?.wifi_ssid && (
        <p className="mt-2.5 truncate text-[11px] text-[var(--text-tertiary)]">
          Wi-Fi · {stats.wifi_ssid}
        </p>
      )}
    </div>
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
    const byTarget = new Map(apps.map((app) => [app.target.toLowerCase(), app]));
    return pins.map((pin) => ({
      path: pin,
      entry: byTarget.get(pin.toLowerCase()) ?? null,
    }));
  }, [apps, pins]);

  const launch = (path: string) => {
    void recordLaunch(path).catch(() => {});
    launchApp(path).catch((e) => console.error("flux: widget launch failed", e));
  };

  return (
    <div>
      <Heading>Launch</Heading>
      {tiles === null ? (
        <Quiet>Reading your apps…</Quiet>
      ) : tiles.length === 0 ? (
        <Quiet>Pin an app in Flux and it shows up here.</Quiet>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {tiles.map((tile) => (
            <button
              key={tile.path}
              type="button"
              // The name is the accessible name and the tooltip; the strip is
              // aimed at by icon, the way the pinned grid is.
              title={tile.entry?.name ?? tile.path}
              aria-label={tile.entry?.name ?? tile.path}
              onClick={() => launch(tile.path)}
              className="flex h-10 w-10 items-center justify-center rounded-lg bg-white/5 transition hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            >
              <AppIcon name={tile.entry?.name ?? tile.path} icon={tile.entry?.icon ?? null} size={24} />
            </button>
          ))}
        </div>
      )}
    </div>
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
    <div>
      <Heading>Recent</Heading>
      {files === null ? (
        <Quiet>Looking…</Quiet>
      ) : files.length === 0 ? (
        <Quiet>Nothing opened recently.</Quiet>
      ) : (
        <div className="flex flex-col">
          {files.map((file) => (
            <button
              key={file.path}
              type="button"
              title={file.path}
              onClick={() =>
                openPath(file.path).catch((e) => console.error("flux: widget open failed", e))
              }
              className="flex items-center gap-2 rounded-lg px-1 py-1 text-left transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            >
              <AppIcon name={file.name} icon={file.icon} size={18} />
              <span className="min-w-0 flex-1 truncate text-xs text-[var(--text-secondary)]">
                {file.name}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Open-Meteo's weather codes, folded to the handful of states worth drawing.
 *
 * The full table has 28 entries that differ in ways a 300px card cannot show —
 * "light drizzle" and "moderate drizzle" are the same picture — so they collapse
 * to what changes what you would do: is it wet, is it frozen, is it violent.
 */
const SKY: Array<[number[], string, string]> = [
  [[0, 1], "☀", "Clear"],
  [[2], "⛅", "Partly cloudy"],
  [[3], "☁", "Cloudy"],
  [[45, 48], "🌫", "Fog"],
  [[51, 53, 55, 56, 57], "🌦", "Drizzle"],
  [[61, 63, 65, 66, 67, 80, 81, 82], "🌧", "Rain"],
  [[71, 73, 75, 77, 85, 86], "🌨", "Snow"],
  [[95, 96, 99], "⛈", "Storm"],
];

const sky = (code: number | null) => {
  if (code === null) return { glyph: "·", text: "—" };
  const hit = SKY.find(([codes]) => codes.includes(code));
  return hit ? { glyph: hit[1], text: hit[2] } : { glyph: "·", text: "Unsettled" };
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
      <div>
        <Heading>Weather</Heading>
        <Quiet>Set a location in Settings.</Quiet>
      </div>
    );
  }

  const state = sky(weather?.code ?? null);

  return (
    <div>
      <Heading>Weather</Heading>
      {!weather ? (
        <Quiet>{error ?? "Checking the sky…"}</Quiet>
      ) : (
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="text-2xl leading-none">
            {state.glyph}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-lg leading-tight font-semibold tabular-nums text-[var(--text-primary)]">
              {Math.round(weather.tempC)}°
            </p>
            <p className="truncate text-[11px] text-[var(--text-tertiary)]">
              {state.text} · {weather.place}
            </p>
          </div>
          <p className="shrink-0 text-[11px] tabular-nums text-[var(--text-secondary)]">
            {Math.round(weather.highC)}° / {Math.round(weather.lowC)}°
          </p>
        </div>
      )}
    </div>
  );
}
