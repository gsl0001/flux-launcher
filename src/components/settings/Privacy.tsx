import { useCallback, useEffect, useState } from "react";
import { AnimatePresence } from "framer-motion";

import Card from "../Card";
import ConfirmDialog from "../ConfirmDialog";
import { BUTTON_CLASS, formatBytes } from "./controls";
import { useNotify } from "../../lib/notify";
import { report as perfReport } from "../../lib/perf";
import {
  clipboardClear,
  clipboardStatus,
  copyDiagnostics,
  openLogFolder,
  processStats,
  saveDiagnosticsBundle,
  type ClipStatus,
  type ProcessStats,
} from "../../lib/commands";

/**
 * Settings → Privacy (05, §4.7 and §7).
 *
 * The prose is §7.1's statement verbatim, because PR-1 makes every clause of it
 * testable and a paraphrase would break that mapping. The inventory is §7.2's
 * table with the sizes Flux can actually read filled in live; a row whose size
 * needs a directory walk Flux has no command for says so rather than showing a
 * number nobody measured.
 */

/**
 * §7.1's statement, split into the clauses PR-1 requires be individually
 * testable. Exported so the test asserts the shipped copy rather than a
 * paraphrase of it.
 */
export const PRIVACY_STATEMENT = [
  "Flux runs entirely on your computer.",
  "There is no account, no sign-in, and no server. Flux does not send your searches, your files, your clipboard, your window titles, or anything about how you use it to anyone — including us. There is no telemetry, and there is no setting to turn telemetry on, because none was built.",
  "Flux makes exactly two kinds of network request. It checks for updates, and only if you leave update checks on. And when you press Enter on a “search the web” result, it opens that search in your browser — because you asked it to.",
  "What Flux keeps, it keeps in one folder on this machine, and you can look inside it, export it, or delete all of it from this page.",
  "Flux honours the markers apps use to say “don’t record this”. Password managers set them on copied passwords, and Flux never stores that content.",
] as const;

/** §7.2's data inventory. `size` is filled in at render where Flux can read it. */
export interface InventoryRow {
  what: string;
  where: string;
  encrypted: string;
  retention: string;
  deleteBy: string;
}

export const DATA_INVENTORY: readonly InventoryRow[] = [
  {
    what: "Settings",
    where: "%AppData%\\com.flux.launcher\\flux.config.json",
    encrypted: "No — there are no secrets in it",
    retention: "Until changed",
    deleteBy: "Diagnostics → Reset, or delete the file",
  },
  {
    what: "Config backups",
    where: "flux.config.json.bak, flux.config.json.v<n>.bak",
    encrypted: "No",
    retention: "One corruption slot, one per schema",
    deleteBy: "Delete the files",
  },
  {
    what: "Launch history",
    where: "%AppData%\\com.flux.launcher\\usage.json",
    encrypted: "No",
    retention: "500 entries, least-recently-used first",
    deleteBy: "Delete the file — search rebuilds it",
  },
  {
    what: "App icon cache",
    where: "%LocalAppData%\\Flux\\cache\\icons\\",
    encrypted: "No",
    retention: "200 MB, 90 days",
    deleteBy: "Delete the folder — it refills itself",
  },
  {
    what: "Window thumbnails",
    where: "%LocalAppData%\\Flux\\cache\\thumbs\\",
    encrypted: "No",
    retention: "500 MB, 30 days",
    deleteBy: "Delete the folder",
  },
  {
    what: "Quick Look previews",
    where: "%LocalAppData%\\Flux\\cache\\preview\\",
    encrypted: "No",
    retention: "200 MB, 7 days",
    deleteBy: "Delete the folder",
  },
  {
    what: "Clipboard history",
    where: "%LocalAppData%\\Flux\\store\\clipboard\\",
    encrypted: "Yes — DPAPI, your account",
    retention: "Your retention and size settings",
    deleteBy: "Delete everything below, or Clipboard → Clear history",
  },
  {
    what: "Snippets",
    where: "%LocalAppData%\\Flux\\store\\snippets.json",
    encrypted: "No — you wrote them",
    retention: "Until deleted",
    deleteBy: "The Snippets editor, or delete the file",
  },
  {
    what: "Logs",
    where: "%LocalAppData%\\Flux\\logs\\flux-YYYY-MM-DD.jsonl",
    encrypted: "No — redacted as they are written",
    retention: "5 files, 5 MB each",
    deleteBy: "Diagnostics → Open log folder",
  },
  {
    what: "Crash reports",
    where: "%LocalAppData%\\Flux\\crashes\\",
    encrypted: "No",
    retention: "10 files",
    deleteBy: "Delete the folder",
  },
  {
    what: "Diagnostics you export",
    where: "Wherever you saved it",
    encrypted: "No",
    retention: "Yours",
    deleteBy: "Delete it",
  },
] as const;

export function Privacy() {
  const notify = useNotify();
  const [clip, setClip] = useState<ClipStatus | null>(null);
  const [stats, setStats] = useState<ProcessStats | null>(null);
  const [wiping, setWiping] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);

  /** ST-15: every size shown is read at render, never hardcoded. */
  const refresh = useCallback(() => {
    clipboardStatus().then(setClip, (e) =>
      console.error("flux: could not read the clipboard status", e),
    );
    processStats().then(setStats, (e) =>
      console.error("flux: could not read the process statistics", e),
    );
  }, []);

  useEffect(refresh, [refresh]);

  const sizeFor = (what: string): string | null => {
    if (what === "Clipboard history") return clip ? formatBytes(clip.used_bytes) : null;
    if (what === "Logs") return stats ? formatBytes(stats.log_bytes) : null;
    return null;
  };

  const copy = async () => {
    try {
      const block = await copyDiagnostics(perfReport());
      await navigator.clipboard.writeText(block);
      setSaved("Diagnostics copied to the clipboard.");
    } catch (e) {
      console.error("flux: could not copy the diagnostics", e);
      notify("The diagnostics could not be copied.");
    }
  };

  const save = async () => {
    try {
      // PR-7: it is written, never sent. The path it wrote is reported so the
      // user can go and read it before sending it anywhere themselves.
      setSaved(`Diagnostics written to ${await saveDiagnosticsBundle(perfReport())}`);
    } catch (e) {
      console.error("flux: could not write the diagnostics bundle", e);
      notify(
        typeof e === "string"
          ? `The diagnostics bundle could not be written — ${e}`
          : "The diagnostics bundle could not be written.",
      );
    }
  };

  /**
   * PR-3's "delete everything Flux has stored", as far as this build can reach.
   *
   * The clipboard store is the one encrypted store and the only one with a
   * delete command, so it is what actually goes; the caches and the logs are
   * named with their folders so the user can finish the job, rather than being
   * quietly left behind under a button that claimed to remove everything.
   */
  const wipe = async () => {
    setWiping(false);
    try {
      await clipboardClear();
      setSaved("The clipboard history is gone. Flux is still running on your settings.");
    } catch (e) {
      console.error("flux: could not delete the stored data", e);
      notify("The clipboard history could not be deleted.");
    }
    refresh();
  };

  return (
    <div className="flex flex-col gap-4">
      <Card title="What Flux does with your data">
        <div className="flex flex-col gap-3">
          <p className="text-sm font-medium text-[var(--text-primary)]">{PRIVACY_STATEMENT[0]}</p>
          {PRIVACY_STATEMENT.slice(1).map((clause) => (
            <p key={clause} className="text-xs leading-relaxed text-[var(--text-secondary)]">
              {clause}
            </p>
          ))}
        </div>
      </Card>

      <Card title="Where it all lives">
        {/* Horizontally scrollable in its own container: five columns of paths
            must not make the whole page scroll sideways (AX-11). */}
        <div className="flux-scroll overflow-x-auto">
          <table className="w-full min-w-[46rem] border-collapse text-left">
            <caption className="sr-only">
              Everything Flux stores on this machine, where it is, and how to delete it
            </caption>
            <thead>
              <tr className="border-b border-white/10">
                {["What", "Where", "Size", "Encrypted", "Kept", "How to delete"].map((head) => (
                  <th
                    key={head}
                    scope="col"
                    className="px-2 py-1.5 text-xs font-medium text-[var(--text-secondary)]"
                  >
                    {head}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {DATA_INVENTORY.map((row) => (
                <tr key={row.what} className="border-b border-white/5 last:border-b-0">
                  <th
                    scope="row"
                    className="px-2 py-1.5 text-xs font-normal text-[var(--text-primary)]"
                  >
                    {row.what}
                  </th>
                  <td className="px-2 py-1.5 font-mono text-xs text-[var(--text-tertiary)]">
                    {row.where}
                  </td>
                  <td className="px-2 py-1.5 font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                    {sizeFor(row.what) ?? "—"}
                  </td>
                  <td className="px-2 py-1.5 text-xs text-[var(--text-secondary)]">
                    {row.encrypted}
                  </td>
                  <td className="px-2 py-1.5 text-xs text-[var(--text-secondary)]">
                    {row.retention}
                  </td>
                  <td className="px-2 py-1.5 text-xs text-[var(--text-secondary)]">
                    {row.deleteBy}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs text-[var(--text-tertiary)]">
          A dash means Flux has no command that measures that folder yet. Open the folder and look —
          nothing in it is hidden from you.
        </p>
      </Card>

      <Card title="Your data">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => void copy()} className={BUTTON_CLASS}>
            Copy diagnostics
          </button>
          <button type="button" onClick={() => void save()} className={BUTTON_CLASS}>
            Export diagnostics…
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
            Open the data folder
          </button>
          <button
            type="button"
            onClick={() => setWiping(true)}
            className="h-8 rounded-lg border border-[var(--danger)] bg-[var(--danger-soft)] px-3 text-xs text-[var(--danger-text)] transition hover:bg-[var(--danger)]/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          >
            Delete everything Flux has stored
          </button>
        </div>

        <p role="status" className="mt-3 text-xs text-[var(--text-secondary)] empty:hidden">
          {saved ?? ""}
        </p>

        <p className="mt-3 text-xs text-[var(--text-tertiary)]">
          A diagnostics export carries versions, timings, counters and redacted log lines. It never
          carries your queries, your clipboard, your snippets, your window titles or an un-redacted
          path — and it is written to a file, never uploaded.
        </p>
      </Card>

      <Card title="What this does not protect you from">
        {/* §7.3's residual-risk column, published as written. PR-4: Flux does
            not claim a protection it does not have. */}
        <ul className="flex list-disc flex-col gap-2 pl-4 text-xs leading-relaxed text-[var(--text-secondary)]">
          <li>
            Another program running as <em>you</em> can decrypt what DPAPI encrypted. That is the
            operating system's trust boundary, and Flux does not claim otherwise.
          </li>
          <li>
            On a lost or stolen laptop, BitLocker is the actual defence. DPAPI keys follow your
            account password; it is not disk encryption and Flux will not pretend it is.
          </li>
          <li>
            An app that sets no “don't record this” marker and is not on your exclusion list will
            have its copies stored. The exclusion list is pre-filled with the password managers Flux
            found on this machine.
          </li>
          <li>
            The overlay is not hidden from screen recording by default, because that would break
            legitimate demos and screenshots.
          </li>
        </ul>
      </Card>

      <AnimatePresence>
        {wiping && (
          <ConfirmDialog
            message={
              clip
                ? `Delete everything Flux has stored? That is ${clip.items.toLocaleString()} clipboard entries (${formatBytes(clip.used_bytes)}), pinned ones included. Your settings and snippets stay; the caches and logs are listed above with their folders.`
                : "Delete everything Flux has stored? Your clipboard history goes, pinned entries included."
            }
            confirmLabel="Delete everything"
            onConfirm={() => void wipe()}
            onCancel={() => setWiping(false)}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

export default Privacy;
