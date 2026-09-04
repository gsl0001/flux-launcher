import { useCallback, useEffect, useState } from "react";

import Card from "../Card";
import { BUTTON_CLASS, RadioGroup, Readout, formatBytes, formatMs } from "./controls";
import { useNotify } from "../../lib/notify";
import { report as perfReport } from "../../lib/perf";
import type { PerfReport } from "../../lib/perf";
import {
  acknowledgeCrash,
  audioDiagnostics,
  copyDiagnostics,
  crashNotice,
  getSettingsIndex,
  openLogFolder,
  processStats,
  saveDiagnosticsBundle,
  setLogLevel,
  togglesDiagnostics,
  type AudioDiagnostics,
  type CrashNotice,
  type FluxConfig,
  type ProcessStats,
  type ToggleDiagnostic,
} from "../../lib/commands";
import type { UseConfig } from "../../lib/useConfig";

/**
 * Settings → Diagnostics (05, §4.8's read-outs and §4.7's three actions).
 *
 * Read-outs, not settings, except the log level. Everything on this page is a
 * fact about the running process, read when the page opens and re-read on
 * demand — there is no poll, because a page nobody is looking at should not be
 * asking the backend how much memory it is using, and a page somebody *is*
 * looking at is one Refresh away from current.
 *
 * ST-18: these are the same instrumentation the site's numbers come from. A
 * number that cannot be substantiated here may not appear there.
 */

/** PA-46's levels. Anything `EnvFilter` accepts works; these are the useful ones. */
const LOG_LEVELS = [
  { value: "info", label: "Normal", hint: "what happened" },
  { value: "debug", label: "Detailed", hint: "and why" },
  { value: "trace", label: "Everything", hint: "for reproducing a bug" },
] as const;

type LogLevel = (typeof LOG_LEVELS)[number]["value"];

interface DiagnosticsProps {
  config: FluxConfig;
  update: UseConfig["update"];
}

export function Diagnostics({ config }: DiagnosticsProps) {
  const notify = useNotify();
  const [perf, setPerf] = useState<PerfReport>(() => perfReport());
  const [stats, setStats] = useState<ProcessStats | null>(null);
  const [audio, setAudio] = useState<AudioDiagnostics | null>(null);
  const [toggles, setToggles] = useState<ToggleDiagnostic[] | null>(null);
  const [crash, setCrash] = useState<CrashNotice | null>(null);
  const [settingsCount, setSettingsCount] = useState<number | null>(null);
  const [level, setLevel] = useState<LogLevel>("info");
  const [outcome, setOutcome] = useState<string | null>(null);

  const refresh = useCallback(() => {
    // The perf report is frontend state — the ring buffers live in `perf.ts` —
    // so it is read synchronously and does not need a round trip.
    setPerf(perfReport());
    processStats().then(setStats, (e) =>
      console.error("flux: could not read the process statistics", e),
    );
    audioDiagnostics().then(setAudio, (e) =>
      console.error("flux: could not read the audio diagnostics", e),
    );
    togglesDiagnostics().then(setToggles, (e) =>
      console.error("flux: could not read the toggle diagnostics", e),
    );
    crashNotice().then(setCrash, (e) => console.error("flux: could not read the crash notice", e));
    getSettingsIndex().then(
      (entries) => setSettingsCount(entries.length),
      (e) => console.error("flux: could not read the settings catalogue", e),
    );
  }, []);

  useEffect(refresh, [refresh]);

  const changeLevel = async (next: LogLevel) => {
    // Optimistic: the switch is the user's answer to a question, and PA-46's
    // change takes effect without a restart, so a level that fails to apply is
    // reported rather than left looking applied.
    setLevel(next);
    try {
      await setLogLevel(next);
    } catch (e) {
      console.error("flux: could not change the log level", e);
      notify("The log level could not be changed.");
    }
  };

  const copy = async () => {
    try {
      const block = await copyDiagnostics(perfReport());
      await navigator.clipboard.writeText(block);
      setOutcome("Diagnostics copied to the clipboard.");
    } catch (e) {
      console.error("flux: could not copy the diagnostics", e);
      notify("The diagnostics could not be copied.");
    }
  };

  const save = async () => {
    try {
      setOutcome(`Diagnostics written to ${await saveDiagnosticsBundle(perfReport())}`);
    } catch (e) {
      console.error("flux: could not write the diagnostics bundle", e);
      notify(
        typeof e === "string"
          ? `The diagnostics bundle could not be written — ${e}`
          : "The diagnostics bundle could not be written.",
      );
    }
  };

  const uptime = stats ? Math.round(stats.uptime_ms / 1000) : null;

  return (
    <div className="flex flex-col gap-4">
      {/* PA-50. Above everything else, because it is the one row on this page
          that is news rather than a reading, and it is dismissible so that
          reopening Settings after reading it is quiet. */}
      {crash?.unacknowledged && (
        <Card title="Since you were last here">
          <div className="flex items-start justify-between gap-4">
            <p className="text-xs text-amber-200/85">
              Flux closed unexpectedly {crash.count === 1 ? "once" : `${crash.count} times`}. The
              details are in the crash folder beside the logs; nothing was sent anywhere.
            </p>
            <button
              type="button"
              onClick={() => {
                const at = crash.at_ms;
                setCrash({ ...crash, unacknowledged: false });
                acknowledgeCrash(at).catch((e) =>
                  console.error("flux: could not acknowledge the crash", e),
                );
              }}
              className={BUTTON_CLASS}
            >
              Dismiss
            </button>
          </div>
        </Card>
      )}

      <Card
        title="Performance"
        action={
          <button type="button" onClick={refresh} className={BUTTON_CLASS}>
            Refresh
          </button>
        }
      >
        <div className="flex flex-col">
          {/* ST-16's eight readings. A dash rather than a zero where there is
              no sample yet: "0 ms" is a claim, and an empty ring buffer is not
              a fast one. */}
          <Readout label="Keystroke to paint, p50" value={formatMs(perf.keystroke_p50)} />
          <Readout label="Keystroke to paint, p99" value={formatMs(perf.keystroke_p99)} />
          <Readout label="Keystroke samples" value={perf.keystroke_samples.toLocaleString()} />
          <Readout label="Cold invoke, p99" value={formatMs(perf.cold_invoke_p99)} />
          <Readout label="Working set, this process" value={stats ? formatBytes(stats.host_bytes) : "—"} />
          <Readout label="Working set, webview" value={stats ? formatBytes(stats.webview_bytes) : "—"} />
          <Readout label="Working set, total" value={stats ? formatBytes(stats.total_bytes) : "—"} />
          <Readout label="Log size" value={stats ? formatBytes(stats.log_bytes) : "—"} />
        </div>
        <p className="mt-3 text-xs text-[var(--text-tertiary)]">
          Measured on this machine, in this session. These are the same numbers any published claim
          about Flux's speed has to come from.
        </p>
      </Card>

      <Card title="This build">
        <div className="flex flex-col">
          <Readout label="Version" value={stats?.version ?? "—"} />
          <Readout label="Config schema" value={String(config.schema)} />
          <Readout
            label="Running for"
            value={uptime === null ? "—" : uptime < 90 ? `${uptime} s` : `${Math.round(uptime / 60)} min`}
          />
          <Readout label="Processes" value={stats ? String(stats.process_count) : "—"} />
          <Readout
            label="Settings catalogue"
            value={settingsCount === null ? "—" : `${settingsCount.toLocaleString()} entries`}
          />
        </div>
      </Card>

      <Card title="Sound and toggles">
        <div className="flex flex-col">
          <Readout
            label="Device switching"
            value={audio ? (audio.switching_available ? "available" : "not on this build") : "—"}
            mono={false}
          />
          <Readout label="Output and input devices" value={audio ? String(audio.endpoint_count) : "—"} />
          <Readout label="Windows build" value={audio ? String(audio.windows_build) : "—"} />
        </div>
        {audio?.probe_error && (
          <p className="mt-2 font-mono text-xs text-amber-200/75">{audio.probe_error}</p>
        )}
        {/* QT-2: what the parser saw, which is exactly the data needed to fix a
            layout that changed under a Windows update. Counted and named, never
            guessed at. */}
        {toggles && toggles.length > 0 && (
          <ul className="mt-3 flex flex-col gap-1">
            {toggles.map((entry) => (
              <li key={`${entry.toggle}-${entry.blob_len}`} className="text-xs text-[var(--text-secondary)]">
                <span className="text-[var(--text-primary)]">{entry.toggle}</span> — {entry.reason}{" "}
                <span className="font-mono text-[var(--text-tertiary)]">
                  (build {entry.windows_build}, {entry.blob_len} bytes)
                </span>
              </li>
            ))}
          </ul>
        )}
        {toggles?.length === 0 && (
          <p className="mt-3 text-xs text-[var(--text-tertiary)]">
            No toggle has refused to read on this machine.
          </p>
        )}
      </Card>

      <Card title="Logs">
        <RadioGroup
          legend="How much Flux writes down"
          value={level}
          choices={LOG_LEVELS.map(({ value, label, hint }) => ({ value, label, hint }))}
          onChange={(next) => void changeLevel(next)}
        />
        <p className="mt-3 text-xs text-[var(--text-secondary)]">
          Takes effect straight away, with no restart. Your queries are never logged at anything,
          paths are cut down to file names, and your home folder is replaced by a placeholder before
          a line is written.
        </p>
      </Card>

      <Card title="Diagnostics">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => void copy()} className={BUTTON_CLASS}>
            Copy diagnostics
          </button>
          <button type="button" onClick={() => void save()} className={BUTTON_CLASS}>
            Save bundle…
          </button>
          <button
            type="button"
            onClick={() =>
              openLogFolder().catch((e) => {
                console.error("flux: could not open the log folder", e);
                notify("The log folder could not be opened.");
              })
            }
            className={BUTTON_CLASS}
          >
            Open log folder
          </button>
        </div>
        <p role="status" className="mt-3 text-xs text-[var(--text-secondary)] empty:hidden">
          {outcome ?? ""}
        </p>
      </Card>
    </div>
  );
}

export default Diagnostics;
