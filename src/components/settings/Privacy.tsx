import { useCallback, useEffect, useState } from "react";
import { AnimatePresence } from "framer-motion";

import BundleExport from "./BundleExport";
import Card from "../Card";
import ConfirmDialog from "../ConfirmDialog";
import { BUTTON_CLASS, formatBytes } from "./controls";
import { useNotify } from "../../lib/notify";
import { report as perfReport } from "../../lib/perf";
import {
  clipboardStatus,
  copyDiagnostics,
  dataInventory,
  networkPolicy,
  openDataFolder,
  wipeAllData,
  type ClipStatus,
  type DataEntry,
  type NetworkPolicy,
} from "../../lib/commands";
import type { UseConfig } from "../../lib/useConfig";

/**
 * Settings → Privacy (05, §4.7 and §7).
 *
 * The prose is §7.1's statement verbatim, because PR-1 makes every clause of it
 * testable and a paraphrase would break that mapping.
 *
 * The inventory's paths and sizes come from `data_inventory`, which walks the
 * real data roots. PR-2 requires the table be generated from the same table as
 * the specification, and a second copy of the paths in TypeScript is exactly
 * the drift it exists to catch — the enumeration test lives on the Rust side
 * with the walk. What stays here is the prose the backend has no business
 * holding: whether a store is encrypted, how long it is kept, and how to delete
 * it, keyed by the row id Rust returns.
 */

/**
 * §7.1's statement, split into the clauses PR-1 requires be individually
 * testable. Exported so the test asserts the shipped copy rather than a
 * paraphrase of it.
 */
export const PRIVACY_STATEMENT = [
  "Flux runs entirely on your computer.",
  "There is no account, no sign-in, and no server. Flux does not send your searches, your files, your clipboard, your window titles, or anything about how you use it to anyone — including us. There is no telemetry, and there is no setting to turn telemetry on, because none was built.",
  "Flux makes three kinds of network request, and you ask for two of them yourself. It checks for updates, and only if you leave update checks on. When you press Enter on a “search the web” result, it opens that search in your browser — because you asked it to. And once you have turned the weather card on, set a place and pressed Connect, Flux asks Open-Meteo where that place is and what the weather there is; turn the card off, clear the place or disconnect and it stops.",
  "What Flux keeps, it keeps in one folder on this machine, and you can look inside it, export it, or delete all of it from this page.",
  "Flux honours the markers apps use to say “don’t record this”. Password managers set them on copied passwords, and Flux never stores that content.",
] as const;

/** §7.2's prose columns, keyed by the `id` `data_inventory` returns. */
export interface InventoryProse {
  encrypted: string;
  retention: string;
  deleteBy: string;
}

/**
 * A row Rust reports that this map does not know is still rendered — with its
 * real path and size, and empty prose — rather than dropped. A store the user
 * can see on disk must not be missing from the page that claims to list them
 * all, and an unexplained row is a smaller failure than a hidden one.
 */
export const DATA_INVENTORY: Readonly<Record<string, InventoryProse>> = {
  config: {
    encrypted: "No — there are no secrets in it",
    retention: "Until changed",
    deleteBy: "Diagnostics → Reset, or delete the file",
  },
  config_backups: {
    encrypted: "No",
    retention: "One corruption slot, one per schema",
    deleteBy: "Delete the files",
  },
  usage: {
    encrypted: "No",
    retention: "500 entries, least-recently-used first",
    deleteBy: "Delete the file — search rebuilds it",
  },
  icons: {
    encrypted: "No",
    retention: "200 MB, 90 days",
    deleteBy: "Delete the folder — it refills itself",
  },
  notes: {
    encrypted: "No — you wrote them",
    retention: "Until deleted",
    deleteBy: "Clear the card, or delete the file",
  },
  settings_index_user: {
    encrypted: "No — you wrote them",
    retention: "Until deleted",
    deleteBy: "Delete the file — the shipped catalogue is unaffected",
  },
  widget_themes: {
    encrypted: "No — you wrote them",
    retention: "Until deleted",
    deleteBy: "Delete the file — the built-in themes are unaffected",
  },
  thumbs: {
    encrypted: "No",
    retention: "500 MB, 30 days",
    deleteBy: "Delete the folder",
  },
  clipboard: {
    encrypted: "Yes — DPAPI, your account",
    retention: "Your retention and size settings",
    deleteBy: "Delete everything below, or Clipboard → Clear history",
  },
  snippets: {
    encrypted: "No — you wrote them",
    retention: "Until deleted",
    deleteBy: "The Snippets editor, or delete the file",
  },
  logs: {
    encrypted: "No — redacted as they are written",
    retention: "5 files, 5 MB each",
    deleteBy: "Diagnostics → Open log folder",
  },
  crashes: {
    encrypted: "No",
    retention: "10 files",
    deleteBy: "Delete the folder",
  },
} as const;

/**
 * §7.2's last row, which is not on this machine and so is not walked: a bundle
 * the user exported lives wherever they put it, and PR-3 explicitly leaves it
 * alone. Rendered from here rather than measured, and it says so.
 */
const EXPORTED_DIAGNOSTICS = {
  what: "Diagnostics you export",
  path: "Wherever you saved it",
  encrypted: "No",
  retention: "Yours",
  deleteBy: "Delete it",
} as const;

interface PrivacyProps {
  /**
   * `useConfig().update`. A wipe rewrites the config on disk, so the running
   * app has to be handed what was written — exactly as ST-17's Reset row does.
   */
  update: UseConfig["update"];
}

export function Privacy({ update }: PrivacyProps) {
  const notify = useNotify();
  const [clip, setClip] = useState<ClipStatus | null>(null);
  const [inventory, setInventory] = useState<DataEntry[] | null>(null);
  const [policy, setPolicy] = useState<NetworkPolicy | null>(null);
  const [policyFailed, setPolicyFailed] = useState(false);
  const [wiping, setWiping] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);

  /** ST-15: every size shown is read at render, never hardcoded. */
  const refresh = useCallback(() => {
    clipboardStatus().then(setClip, (e) =>
      console.error("flux: could not read the clipboard status", e),
    );
    dataInventory().then(setInventory, (e) =>
      console.error("flux: could not read the data inventory", e),
    );
    networkPolicy().then(
      (read) => {
        setPolicy(read);
        setPolicyFailed(false);
      },
      (e) => {
        console.error("flux: could not read the network policy", e);
        // Said rather than left as a blank space under the heading: this card
        // is the answer to "what does Flux talk to", and a card that renders
        // nothing reads as "nothing" — the one wrong answer it can give.
        setPolicyFailed(true);
      },
    );
  }, []);

  useEffect(refresh, [refresh]);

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

  /**
   * PR-3's "delete everything Flux has stored", for real.
   *
   * Every row of the inventory except the config goes, and the config is
   * rewritten with defaults — which is PR-3's acceptance word for word: the
   * data folder is left holding a freshly written default config, and Flux
   * keeps running. A row that would not go is named rather than swallowed; a
   * button that claimed to delete everything and quietly left a store behind is
   * the one failure this action may not have.
   *
   * The defaults Rust wrote are pushed back through `update`, for the reason
   * ST-17's Reset row does the same: without it the app is still holding the
   * settings that are no longer on disk, and the next write of any kind — a
   * pin, an accent — would merge onto them and put the deleted config back.
   */
  const wipe = async () => {
    setWiping(false);
    try {
      const report = await wipeAllData();
      if (report.config) await update(report.config);
      setSaved(
        report.failed.length > 0
          ? `Deleted ${report.removed.length}. These would not go: ${report.failed.join("; ")}`
          : "Everything Flux had stored is gone, and your settings are back to their defaults. Flux is still running.",
      );
    } catch (e) {
      console.error("flux: could not delete the stored data", e);
      notify(
        typeof e === "string"
          ? `Not everything could be deleted — ${e}`
          : "The stored data could not be deleted.",
      );
    }
    refresh();
  };

  /** The bytes of every row that is on disk, for the confirm's wording. */
  const totalBytes = (inventory ?? []).reduce((sum, row) => sum + row.bytes, 0);
  const presentRows = (inventory ?? []).filter((row) => row.exists).length;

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
              {(inventory ?? []).map((row) => {
                const prose = DATA_INVENTORY[row.id];
                return (
                  <tr key={row.id} className="border-b border-white/5">
                    <th
                      scope="row"
                      className="px-2 py-1.5 text-xs font-normal text-[var(--text-primary)]"
                    >
                      {row.what}
                    </th>
                    <td className="px-2 py-1.5 font-mono text-xs text-[var(--text-tertiary)]">
                      {row.path}
                    </td>
                    <td className="px-2 py-1.5 font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                      {/* Nothing on disk is "nothing", not a dash: a dash means
                          "not measured", and every row here now is. */}
                      {row.exists ? formatBytes(row.bytes) : "nothing yet"}
                    </td>
                    <td className="px-2 py-1.5 text-xs text-[var(--text-secondary)]">
                      {prose?.encrypted ?? ""}
                    </td>
                    <td className="px-2 py-1.5 text-xs text-[var(--text-secondary)]">
                      {prose?.retention ?? ""}
                    </td>
                    <td className="px-2 py-1.5 text-xs text-[var(--text-secondary)]">
                      {prose?.deleteBy ?? ""}
                    </td>
                  </tr>
                );
              })}
              <tr className="border-b border-white/5 last:border-b-0">
                <th
                  scope="row"
                  className="px-2 py-1.5 text-xs font-normal text-[var(--text-primary)]"
                >
                  {EXPORTED_DIAGNOSTICS.what}
                </th>
                <td className="px-2 py-1.5 font-mono text-xs text-[var(--text-tertiary)]">
                  {EXPORTED_DIAGNOSTICS.path}
                </td>
                <td className="px-2 py-1.5 font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                  —
                </td>
                <td className="px-2 py-1.5 text-xs text-[var(--text-secondary)]">
                  {EXPORTED_DIAGNOSTICS.encrypted}
                </td>
                <td className="px-2 py-1.5 text-xs text-[var(--text-secondary)]">
                  {EXPORTED_DIAGNOSTICS.retention}
                </td>
                <td className="px-2 py-1.5 text-xs text-[var(--text-secondary)]">
                  {EXPORTED_DIAGNOSTICS.deleteBy}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs text-[var(--text-tertiary)]">
          {inventory === null
            ? "Measuring…"
            : `Every path and size above was read from this machine just now — ${formatBytes(totalBytes)} across ${presentRows} of ${inventory.length} places.`}
        </p>
      </Card>

      {/* ST-15's network line, and PR-8's list of what makes it.

          Rendered from `network_policy` rather than written out here: the
          prose used to say "the only other outbound request", which was untrue
          for as long as the weather card shipped, and a second copy of the
          policy in TypeScript is how it stayed untrue. Rust holds one list, the
          PA-52 allow-list is checked against it, and this reads it. */}
      <Card title="What Flux talks to">
        <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
          Update checks go to{" "}
          <span className="font-mono text-[var(--text-primary)]">
            {policy?.updater_origin ?? "the update endpoint"}
          </span>
          , and nothing here is an analytics endpoint, a crash-report upload or a model API — there
          are none of those, and there is no setting that adds one.
        </p>

        {/* `?? []` rather than `policy.outbound`: a frontend newer than the
            build it is talking to would otherwise take the whole Settings page
            down over a field that was not there yet. */}
        {/* The same three states the inventory above has: reading it, the
            answer, and a reading that did not happen. */}
        {policy === null && (
          <p className="mt-3 text-xs text-[var(--text-tertiary)]">
            {policyFailed
              ? "The network policy could not be read, so this list is not the whole answer. Reopen Settings to try again."
              : "Reading the network policy…"}
          </p>
        )}

        {policy && (
          <ul className="mt-3 flex list-none flex-col gap-2">
            {(policy.outbound ?? []).map((kind) => (
              <li
                key={kind.id}
                className="rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-xs leading-relaxed"
              >
                <p className="text-[var(--text-primary)]">{kind.what}</p>
                <p className="text-[var(--text-secondary)]">{kind.when}.</p>
                <p className="mt-0.5 font-mono text-[var(--text-tertiary)]">
                  {kind.hosts.join(", ")}
                </p>
              </li>
            ))}
          </ul>
        )}

        {policy && (
          <p className="mt-3 text-xs text-[var(--text-tertiary)]">
            Every host this build is allowed to name:{" "}
            <span className="font-mono">{policy.hosts.join(", ")}</span>.
          </p>
        )}
      </Card>

      <Card title="Your data">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => void copy()} className={BUTTON_CLASS}>
            Copy diagnostics
          </button>
          <BundleExport label="Export diagnostics…" onOutcome={setSaved} />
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
            Open the data folder
          </button>
          <button
            type="button"
            onClick={() => setWiping(true)}
            className="danger-action h-8 rounded-lg border px-3 text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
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
            // KB-11: the question carries the counts, and it names what
            // survives as well as what goes — "everything" is a word people
            // reasonably read as including the app itself.
            message={
              inventory
                ? `Delete everything Flux has stored? That is ${formatBytes(totalBytes)} across ${presentRows} ${presentRows === 1 ? "place" : "places"}${
                    clip ? `, including ${clip.items.toLocaleString()} clipboard entries and the ${clip.pinned.toLocaleString()} pinned ones` : ""
                  }, plus your snippets, caches, logs and crash files. Your settings go back to their defaults and Flux keeps running. Anything you exported yourself is left alone.`
                : "Delete everything Flux has stored? Your clipboard history, snippets, caches, logs and crash files go, your settings go back to their defaults, and Flux keeps running."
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
