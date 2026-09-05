import { useCallback, useEffect, useState } from "react";
import { AnimatePresence } from "framer-motion";

import BundleExport from "./BundleExport";
import Card from "../Card";
import ConfirmDialog from "../ConfirmDialog";
import { BUTTON_CLASS, RadioGroup, Readout, formatBytes, formatMs } from "./controls";
import { useNotify } from "../../lib/notify";
import { report as perfReport } from "../../lib/perf";
import type { PerfReport } from "../../lib/perf";
import {
  SYNC_BUDGET_MS,
  sourceReport,
  syncTotalReport,
  type SourceLatency,
} from "../../lib/perf/sources";
import { panelReadings, type PerfFieldName } from "../../lib/perf/report";
import {
  acknowledgeCrash,
  audioDiagnostics,
  captureDiagnostics,
  copyDiagnostics,
  crashNotice,
  dataInventory,
  getSettingsIndex,
  logTail,
  openDataFolder,
  openLogFolder,
  processStats,
  resetConfig,
  setLogLevel,
  togglesDiagnostics,
  type AudioDiagnostics,
  type CaptureDiagnostics,
  type CrashNotice,
  type DataEntry,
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

/**
 * The `PERF_FIELDS` this session can actually put a number against.
 *
 * Written out in full: every field name, with `undefined` for the ones no
 * running app can supply, and checked against `PERF_FIELDS` by the `satisfies`
 * below. A partial object would compile with a field missing, which is how
 * `cold_invoke_p50` came to be absent from this card while its p99 was on it:
 * the session records both, and only one was listed. Adding a field to the
 * fixture now fails to compile here until this map says what the panel can do
 * about it.
 *
 * The `undefined`s are the fields measured by a harness that is not a running
 * app: PA-30's two sizes, SI-50's helper and index, PA-31's process-start time,
 * WS-59's idle CPU, WS-20's enumeration, PA-29's idle working set and PA-29's
 * timing of its own reading. The card draws each of them with the reason it is
 * absent rather than with a zero.
 *
 * PA-29's memory is two rows, and the panel fills the second one. What it can
 * read is private commit over the tree, taken now — a different quantity from
 * the idle resident sample PA-29 budgets, not the same one read at a different
 * moment, and about twice its size on a WebView2 tree. So it goes to
 * `live_memory_ui_tree_commit_bytes`, which carries no ceiling, and the
 * budgeted row is left to `scripts/verify-release.ps1` and says so.
 */
function measuredNow(
  perf: PerfReport,
  syncP99: number | undefined,
  stats: ProcessStats | null,
): Partial<Record<PerfFieldName, number | undefined>> {
  return {
    keystroke_p50: perf.keystroke_p50,
    keystroke_p99: perf.keystroke_p99,
    sync_sources_p99: syncP99,
    overlay_entrance_ms: undefined,
    window_enumeration_p99: undefined,
    process_stats_p99: undefined,
    cold_invoke_p50: perf.cold_invoke_p50,
    cold_invoke_p99: perf.cold_invoke_p99,
    process_start_ms: undefined,
    // WS-59's budget is 0.5 % of a core over sixty *idle* seconds, and the panel
    // is open, which is not idle. A live CPU figure under an idle ceiling would
    // be the one mistake `panelNote` exists to stop, and unlike PA-29's working
    // set there is no reading of the same quantity to note: sampling it here
    // would measure the settings page.
    idle_cpu_percent: undefined,
    idle_memory_ui_tree_bytes: undefined,
    live_memory_ui_tree_commit_bytes: stats?.total_bytes,
    helper_working_set_bytes: undefined,
    index_size_bytes: undefined,
    installer_bytes: undefined,
    installed_footprint_bytes: undefined,
  } satisfies Record<PerfFieldName, number | undefined>;
}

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
  /** ST-17's "Re-run onboarding": App owns the branch, so the page asks. */
  onRerunOnboarding?: () => void;
}

export function Diagnostics({ config, update, onRerunOnboarding }: DiagnosticsProps) {
  const notify = useNotify();
  const [perf, setPerf] = useState<PerfReport>(() => perfReport());
  const [sources, setSources] = useState<SourceLatency[]>(() => sourceReport());
  const [syncTotal, setSyncTotal] = useState(() => syncTotalReport());
  const [stats, setStats] = useState<ProcessStats | null>(null);
  const [audio, setAudio] = useState<AudioDiagnostics | null>(null);
  const [toggles, setToggles] = useState<ToggleDiagnostic[] | null>(null);
  const [crash, setCrash] = useState<CrashNotice | null>(null);
  const [settingsCount, setSettingsCount] = useState<number | null>(null);
  const [level, setLevel] = useState<LogLevel>("info");
  const [outcome, setOutcome] = useState<string | null>(null);
  // ST-17's rows: the last 200 log lines, the capture readings, and the config
  // row's real path and backup, which come from the inventory rather than being
  // spelled again here (PR-2).
  const [tail, setTail] = useState<string[] | null>(null);
  const [capture, setCapture] = useState<CaptureDiagnostics | null>(null);
  const [inventory, setInventory] = useState<DataEntry[] | null>(null);
  const [resetting, setResetting] = useState(false);

  const refresh = useCallback(() => {
    // The perf report is frontend state — the ring buffers live in `perf.ts` —
    // so it is read synchronously and does not need a round trip.
    setPerf(perfReport());
    setSources(sourceReport());
    setSyncTotal(syncTotalReport());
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
    logTail().then(setTail, (e) => console.error("flux: could not read the log tail", e));
    captureDiagnostics().then(setCapture, (e) =>
      console.error("flux: could not read the capture diagnostics", e),
    );
    dataInventory().then(setInventory, (e) =>
      console.error("flux: could not read the data inventory", e),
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

  /**
   * ST-17's Reset row: every setting back to its default, behind a confirm.
   *
   * Rust writes the file and hands back what it wrote, and that whole value is
   * then pushed through `update` — every field, so the merge onto the stale
   * in-memory config resolves to the defaults rather than reinstating them.
   * Without that second step the app would still be holding the settings that
   * are no longer on disk, and the next write of any kind would put them back.
   */
  const reset = async () => {
    setResetting(false);
    try {
      const fresh = await resetConfig();
      await update(fresh);
      setOutcome("Every setting is back to its default.");
      refresh();
    } catch (e) {
      console.error("flux: could not reset the settings", e);
      notify("The settings could not be reset.");
    }
  };

  const uptime = stats ? Math.round(stats.uptime_ms / 1000) : null;
  const row = (id: string) => inventory?.find((entry) => entry.id === id) ?? null;
  const configRow = row("config");
  const backupRow = row("config_backups");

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
          {/* ST-18: one row per field in `PERF_FIELDS`, which is the same list
              the CI harness writes and the generated report renders. Hand-typed
              rows here were the half of ST-18's acceptance that was not met —
              two lists of readings that nothing made agree — so adding a budget
              to the fixture now adds it to this card, and a field this session
              cannot measure says why rather than showing a zero (RL-1). */}
          {panelReadings(measuredNow(perf, syncTotal.p99, stats)).map((reading) => (
            <Readout
              key={reading.name}
              label={reading.label}
              value={reading.value}
              mono={!reading.absent}
            />
          ))}
          {/* PA-31's remaining readings: the session's sample depth, the two
              halves of the working set the row above sums, and the log. */}
          <Readout label="Keystroke samples" value={perf.keystroke_samples.toLocaleString()} />
          <Readout label="Working set, this process" value={stats ? formatBytes(stats.host_bytes) : "—"} />
          <Readout label="Working set, webview" value={stats ? formatBytes(stats.webview_bytes) : "—"} />
          <Readout label="Log size" value={stats ? formatBytes(stats.log_bytes) : "—"} />
          {/* PA-31's eighth value: the version and the build SHA together, so a
              bug report names the build the numbers above came from. */}
          <Readout
            label="Build"
            value={stats ? `${stats.version} (${stats.commit})` : "—"}
          />
        </div>
        {/* SI-88: p50 and p99 per source, read from the ring buffer the pool
            writes around each `load()`. A source with no samples this session is
            absent rather than shown at zero — a source that has not run is not
            a fast one. */}
        {sources.length > 0 && (
          <div className="mt-4">
            <div className="mb-1 text-xs font-medium text-[var(--text-secondary)]">
              Per source, this session
            </div>
            <div className="flex flex-col">
              {sources.map((source) => (
                <Readout
                  key={source.kind}
                  label={`${source.kind} — p50 / p99 (budget ${source.budgetMs} ms)`}
                  value={`${formatMs(source.p50)} / ${formatMs(source.p99)} · ${source.samples.toLocaleString()}`}
                />
              ))}
              <Readout
                label={`Synchronous total, p99 (budget ${SYNC_BUDGET_MS} ms)`}
                value={formatMs(syncTotal.p99)}
              />
            </div>
          </div>
        )}
        <p className="mt-3 text-xs text-[var(--text-tertiary)]">
          Measured on this machine, in this session. The memory row this page can fill is private
          commit, read now, with this page on screen; PA-29's budget is written in resident bytes
          after ten minutes idle, which is a different number and the release script's to take.
          These are the same fields the release report carries, and the same numbers any published
          claim about Flux's speed has to come from.
        </p>
      </Card>

      <Card title="This build">
        <div className="flex flex-col">
          <Readout label="Version" value={stats?.version ?? "—"} />
          {/* The schema is ST-17's Config row, below, and was here first. One
              reading, one place: two rows showing the same number invite the
              reader to wonder which one is current. */}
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

      {/* ST-17's Capture row. Border suppression is a flat no on an unpackaged
          build (PA-24) rather than a reading, and says which, because "no"
          without the reason reads as a machine problem. */}
      <Card title="Capture">
        <div className="flex flex-col">
          <Readout
            label="Windows.Graphics.Capture"
            value={capture ? (capture.wgc_available ? "supported" : "not on this machine") : "—"}
            mono={false}
          />
          <Readout
            label="Border suppression"
            value={capture ? (capture.border_suppression ? "supported" : "no") : "—"}
            mono={false}
          />
          <Readout
            label="Windows with no picture, this session"
            value={capture ? capture.failures.toLocaleString() : "—"}
          />
        </div>
        <p className="mt-3 text-xs text-[var(--text-tertiary)]">
          Suppressing the yellow capture border needs a capability an unpackaged app cannot hold, so
          Flux takes one still per showing instead of capturing continuously.
        </p>
      </Card>

      {/* ST-17's two rows that are not readings at all, and are honest about
          what this build has: neither ships before Horizon 2 / 0.3. */}
      <Card title="Helper service and index">
        <div className="flex flex-col">
          <Readout label="Helper service" value="not installed (Horizon 2)" mono={false} />
          <Readout label="Index health" value="Windows Search fallback only (0.3)" mono={false} />
        </div>
        <p className="mt-3 text-xs text-[var(--text-tertiary)]">
          The elevated indexer and Flux's own file index land in later releases. Until then file
          results come from Windows Search, and there is nothing installed to remove.
        </p>
      </Card>

      <Card
        title="Config"
        action={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                openDataFolder().catch((e) => {
                  console.error("flux: could not open the data folder", e);
                  notify("The data folder could not be opened.");
                })
              }
              className={BUTTON_CLASS}
            >
              Open folder
            </button>
            {onRerunOnboarding && (
              <button type="button" onClick={onRerunOnboarding} className={BUTTON_CLASS}>
                Re-run onboarding
              </button>
            )}
          </div>
        }
      >
        <div className="flex flex-col">
          <Readout label="File" value={configRow?.path ?? "—"} />
          <Readout label="Schema version" value={String(config.schema)} />
          <Readout
            label="Last backup"
            value={backupRow?.exists ? `${configRow?.path ?? "flux.config.json"}.bak` : "none"}
          />
        </div>
        <p className="mt-3 text-xs text-[var(--text-tertiary)]">
          Setup opens again the next time you open Flux; nothing is reset by asking for it.
        </p>
      </Card>

      {/* ST-17's Logs row: the last 200 lines, in-app, beside the folder. */}
      <Card
        title="Recent log lines"
        action={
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
        }
      >
        {tail && tail.length > 0 ? (
          <pre
            aria-label="The last 200 log lines"
            tabIndex={0}
            className="flux-scroll max-h-64 whitespace-pre-wrap break-words rounded-lg border border-white/10 bg-black/30 p-2 font-mono text-xs text-[var(--text-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            style={{ overflow: "auto" }}
          >
            {tail.join("\n")}
          </pre>
        ) : (
          <p className="text-xs text-[var(--text-tertiary)]">
            {tail === null ? "Reading the log…" : "Nothing has been written to today's log yet."}
          </p>
        )}
      </Card>

      <Card title="Diagnostics">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => void copy()} className={BUTTON_CLASS}>
            Copy diagnostics
          </button>
          <BundleExport label="Save bundle…" onOutcome={setOutcome} />
        </div>
        <p role="status" className="mt-3 text-xs text-[var(--text-secondary)] empty:hidden">
          {outcome ?? ""}
        </p>
      </Card>

      {/* Last on the page, because it is the one control here that changes
          something, and it changes everything. */}
      <Card
        title="Reset"
        action={
          <button type="button" onClick={() => setResetting(true)} className="danger-action h-8 rounded-lg border px-3 text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]">
            Reset all settings
          </button>
        }
      >
        <p className="text-xs text-[var(--text-secondary)]">
          Puts every setting back to its default, including your shortcuts, pins and workspaces.
          Your clipboard history and snippets are not touched — the Privacy page deletes those.
        </p>
      </Card>

      <AnimatePresence>
        {resetting && (
          <ConfirmDialog
            message="Reset every setting to its default? Your shortcuts, pins, workspaces and appearance go back to how Flux ships. Your clipboard history and snippets stay."
            confirmLabel="Reset everything"
            onConfirm={() => void reset()}
            onCancel={() => setResetting(false)}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

export default Diagnostics;
