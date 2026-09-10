import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence } from "framer-motion";

import Card from "../Card";
import ConfirmDialog from "../ConfirmDialog";
import {
  BUTTON_CLASS,
  EditableList,
  NumberField,
  RadioGroup,
  Readout,
  SliderRow,
  SwitchRow,
  formatBytes,
} from "./controls";
import { useNotify } from "../../lib/notify";
import { armClipboardNote } from "../../lib/clipboardNote";
import {
  clipboardClear,
  clipboardSetCapture,
  clipboardSetClasses,
  clipboardSetExclusions,
  clipboardSetRetention,
  clipboardStatus,
  openSetting,
  type ClipStatus,
  type FluxConfig,
} from "../../lib/commands";
import type { UseConfig } from "../../lib/useConfig";

/**
 * Settings → Clipboard (05, §4.4).
 *
 * Every control here writes through a dedicated Rust command rather than
 * through `update()` alone, because each one has a side effect the config
 * cannot carry: turning capture off has to stop the listener within one
 * event-loop turn (CL-9), shortening retention has to prune immediately and say
 * how many entries went (ST-8), and changing the exclusions has to reach the
 * running capture service. The commands write the config themselves, so the
 * page re-reads status afterwards instead of writing the same field twice.
 */

/** CL-12's byte budget, in MiB, and the range the slider offers. */
const BUDGET_MIN_MIB = 128;
const BUDGET_MAX_MIB = 8192;
const MIB = 1024 * 1024;

/** ST-4 §4.4's entry cap. `MAX_ITEMS` is CL-11's hard ceiling, which the store
 *  enforces regardless of what is written here — mirrored so the field's bounds
 *  and the store's agree. */
const MIN_ITEMS = 100;
const MAX_ITEMS = 10_000;

/** ST-8's retention choices. `null` is CL-12's "until I delete it" default. */
const RETENTION: Array<{ value: string; label: string; days: number | null }> = [
  { value: "1", label: "24 hours", days: 1 },
  { value: "7", label: "7 days", days: 7 },
  { value: "30", label: "30 days", days: 30 },
  { value: "90", label: "90 days", days: 90 },
  { value: "none", label: "Until I delete it", days: null },
];

const retentionValue = (days: number | null): string =>
  RETENTION.find((r) => r.days === days)?.value ?? "none";

interface ClipboardProps {
  config: FluxConfig;
  /**
   * Most settings on this page have a side effect the config alone cannot
   * carry, so each goes through its own Rust command and that command writes
   * the config — a second write from here would race the first.
   *
   * The exception is the pair of controls whose command writes the config *and*
   * whose value the page draws from `config` on the very next render: the class
   * switches and the entry cap. Those pull the new value back through the same
   * queue the rest of the app reads from, so the control does not sit showing
   * the old answer until Settings is reopened. Optional so the existing call
   * sites keep compiling.
   */
  update?: UseConfig["update"];
}

export function Clipboard({ config, update }: ClipboardProps) {
  const notify = useNotify();
  const [status, setStatus] = useState<ClipStatus | null>(null);
  const [clearing, setClearing] = useState(false);
  /** CL-9's "in the same action": the turn-off, with its checkbox, held open
   *  until the user answers the question about what is already stored. */
  const [stopping, setStopping] = useState(false);
  const [alsoDelete, setAlsoDelete] = useState(false);
  const reads = useRef(0);

  /** Sequenced the way General's hotkey read is: a status read started before a
   *  write must not land after it and reinstate the old counts. */
  const refresh = useCallback(() => {
    const seq = (reads.current += 1);
    clipboardStatus().then(
      (next) => {
        if (seq === reads.current) setStatus(next);
      },
      // Not routed to the strip: this is a read the user did not ask for, and
      // the readouts below say "—" on their own when there is nothing to show.
      (e) => console.error("flux: could not read the clipboard status", e),
    );
  }, []);

  useEffect(() => {
    refresh();
    return () => {
      reads.current += 1;
    };
  }, [refresh]);

  /**
   * CL-9: turning capture off stops the listener and offers to delete what is
   * already stored *in the same action*. The offer is the second argument, and
   * it is deliberately not taken by default — a switch that also wiped a
   * history would be a destructive action with no confirm (KB-11).
   */
  const toggleCapture = async (deleteExisting = false) => {
    const next = !config.clipboard_enabled;
    try {
      await clipboardSetCapture(next, deleteExisting);
    } catch (e) {
      console.error("flux: could not change clipboard capture", e);
      notify(
        next
          ? "Clipboard history could not be turned on."
          : "Clipboard history could not be turned off.",
      );
      return;
    }
    // OB-8: the note is owed the first time capture is switched on, and shown
    // on the next overlay showing that has a clipboard row — not here, where
    // the user is already looking at the setting it would explain.
    if (next) armClipboardNote();
    setStopping(false);
    refresh();
  };

  /**
   * The class switches (05, §4.4).
   *
   * Their own command rather than `update()`, like everything else on this
   * page: the capture service holds its own copy so it does not read the config
   * inside the clipboard lock, and a config write alone would leave that copy
   * disagreeing until the next start-up.
   */
  const setClasses = async (patch: { storeImages?: boolean; storeFiles?: boolean }) => {
    try {
      await clipboardSetClasses(patch.storeImages, patch.storeFiles);
      await update?.({
        ...(patch.storeImages === undefined ? {} : { clipboard_store_images: patch.storeImages }),
        ...(patch.storeFiles === undefined ? {} : { clipboard_store_files: patch.storeFiles }),
      });
    } catch (e) {
      console.error("flux: could not change what the clipboard stores", e);
      notify("That could not be changed.");
    }
  };

  /** ST-4 §4.4's entry cap, written through the retention command. */
  const setMaxItems = async (value: number) => {
    const clamped = Math.min(Math.max(Math.round(value), MIN_ITEMS), MAX_ITEMS);
    try {
      await clipboardSetRetention(undefined, undefined, undefined, clamped);
      await update?.({ clipboard_max_items: clamped });
    } catch (e) {
      console.error("flux: could not change the entry cap", e);
      notify("The maximum number of entries could not be changed.");
    }
    refresh();
  };

  /**
   * ST-8: a shorter window prunes immediately and says how many entries went.
   *
   * The count is a before-and-after difference rather than a return value,
   * because `clipboard_set_retention` reports nothing: the prune it triggers is
   * the capture service's continuous eviction, not a call this page made. The
   * difference is therefore the honest number — it is what actually left the
   * store — and when nothing left, nothing is said.
   */
  const setRetention = async (value: string) => {
    const choice = RETENTION.find((r) => r.value === value);
    if (!choice) return;
    const before = status?.items ?? null;
    try {
      // `undefined` for the budget means "not saying", which leaves it alone;
      // `clearMaxAge` is how "until I delete it" is expressed, because passing
      // no age would mean the same "not saying" and never clear it.
      await clipboardSetRetention(undefined, choice.days ?? undefined, choice.days === null);
    } catch (e) {
      console.error("flux: could not change clipboard retention", e);
      notify("The retention setting could not be changed.");
      return;
    }
    try {
      const after = await clipboardStatus();
      setStatus(after);
      reads.current += 1;
      const removed = before === null ? 0 : before - after.items;
      if (removed > 0) {
        notify(`${removed} ${removed === 1 ? "entry" : "entries"} older than that were removed.`);
      }
    } catch (e) {
      console.error("flux: could not read the clipboard status", e);
    }
  };

  const setBudget = async (mib: number) => {
    try {
      await clipboardSetRetention(mib * MIB);
    } catch (e) {
      console.error("flux: could not change the clipboard budget", e);
      notify("The store size could not be changed.");
    }
    refresh();
  };

  const setExclusions = async (exclude: string[]) => {
    try {
      await clipboardSetExclusions(exclude);
    } catch (e) {
      console.error("flux: could not change the clipboard exclusions", e);
      notify("The excluded apps could not be saved.");
    }
    refresh();
  };

  const clear = async () => {
    setClearing(false);
    try {
      await clipboardClear();
    } catch (e) {
      console.error("flux: could not clear the clipboard history", e);
      notify("The clipboard history could not be cleared.");
    }
    refresh();
  };

  const budgetMib = Math.round(config.clipboard_budget_bytes / MIB);

  return (
    <div className="flex flex-col gap-4">
      <Card title="History">
        <div className="flex flex-col gap-5">
          <SwitchRow
            title="Capture clipboard history"
            // OB-7's default and its reasons, in the one place the setting can
            // be changed after onboarding.
            description="Off until you say otherwise. When it is on, Flux records what you copy so you can find it again. Everything stays on this machine, encrypted for your account."
            checked={config.clipboard_enabled}
            // CL-9: turning it *off* is the case that carries an offer, so it
            // opens the panel below instead of applying straight away. Turning
            // it on has nothing to ask about.
            onToggle={() => {
              if (config.clipboard_enabled) {
                setAlsoDelete(false);
                setStopping(true);
              } else {
                void toggleCapture();
              }
            }}
          />

          {/* CL-9's "offers 'delete everything Flux has stored' as a checkbox
              in the same action". A checkbox rather than a second confirm
              dialog because that is what the requirement asks for, and it is
              deliberately unticked: a switch that also wiped a history would be
              a destructive action with no confirm (KB-11). */}
          {stopping && (
            <div className="rounded-lg border border-white/10 bg-black/25 p-3">
              <p className="text-xs text-[var(--text-secondary)]">
                Flux will stop recording what you copy straight away.
                {status && status.items > 0
                  ? ` ${status.items.toLocaleString()} ${status.items === 1 ? "entry is" : "entries are"} already stored.`
                  : " Nothing is stored right now."}
              </p>
              <label className="mt-2 flex items-start gap-2 text-xs text-[var(--text-primary)]">
                <input
                  type="checkbox"
                  checked={alsoDelete}
                  onChange={(e) => setAlsoDelete(e.target.checked)}
                  className="mt-0.5 accent-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                />
                <span>
                  Also delete everything Flux has stored, pinned entries included. This cannot be
                  undone.
                </span>
              </label>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void toggleCapture(alsoDelete)}
                  className={
                    alsoDelete
                      ? "danger-action h-8 rounded-lg border px-3 text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      : BUTTON_CLASS
                  }
                >
                  {alsoDelete ? "Turn off and delete" : "Turn off"}
                </button>
                <button type="button" onClick={() => setStopping(false)} className={BUTTON_CLASS}>
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* CL-20: Windows keeps its own 25-item history on Win+V, and Flux
              never touches the registry key that controls it. Shown only when
              Windows' history is actually on, so it is information rather than
              a lecture. */}
          {status?.windows_history === true && (
            <p className="rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-xs text-[var(--text-secondary)]">
              Windows also keeps a 25-item history on Win+V; Flux does not touch it.{" "}
              <button
                type="button"
                onClick={() =>
                  openSetting("ms-settings.clipboard").catch((e) =>
                    console.error("flux: could not open the Windows clipboard settings", e),
                  )
                }
                className="rounded px-1 text-[var(--accent-text)] underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                Open Windows clipboard settings
              </button>
            </p>
          )}
        </div>
      </Card>

      <Card title="Retention">
        <div className="flex flex-col gap-5">
          <RadioGroup
            legend="Keep entries for"
            value={retentionValue(config.clipboard_max_age_days)}
            choices={RETENTION.map(({ value, label }) => ({ value, label }))}
            onChange={(value) => void setRetention(value)}
          />

          <SliderRow
            label="Store size budget"
            description="Oldest unpinned entries are evicted first, to 10% of headroom. Pinned items are exempt up to their own 256 MB ceiling."
            value={budgetMib}
            min={BUDGET_MIN_MIB}
            max={BUDGET_MAX_MIB}
            step={128}
            format={(mib) => formatBytes(mib * MIB)}
            onChange={(mib) => void setBudget(mib)}
          />
        </div>
      </Card>

      <Card title="What is stored">
        <div className="flex flex-col">
          {/* Read-only, per CL-11. These are the caps the capture service
              enforces; over one of them an item is stored truncated and badged,
              and pasting it is refused with a named reason rather than
              silently skipped. */}
          <Readout label="Text, HTML and RTF" value="8 MB each" />
          <Readout label="Images" value="64 MB" />
          <Readout label="File lists" value="1024 paths" />
          <Readout label="Encryption" value="DPAPI, your account" mono={false} />
        </div>
        <p className="mt-3 text-xs text-[var(--text-secondary)]">
          Encrypted at rest with a key held by Windows DPAPI for your account. The Privacy page says
          where it lives and how to delete it.
        </p>

        {/* 05, §4.4's two class switches. Both on by default. Off means the
            format is never even fetched, so a screenshot you did not want kept
            is not read into memory and then discarded. */}
        <div className="mt-5 flex flex-col gap-5">
          <SwitchRow
            title="Store images"
            description="Screenshots and copied pictures are kept, thumbnailed for the list. Off, a copied image is not read at all."
            checked={config.clipboard_store_images}
            onToggle={() => void setClasses({ storeImages: !config.clipboard_store_images })}
          />
          <SwitchRow
            title="Store file lists"
            description="Copying files in Explorer records the paths, so you can paste the same selection again. Off, a copied selection is not read at all."
            checked={config.clipboard_store_files}
            onToggle={() => void setClasses({ storeFiles: !config.clipboard_store_files })}
          />
        </div>
      </Card>

      <Card title="Excluded apps">
        <p className="mb-3 text-xs text-[var(--text-secondary)]">
          Copies made in these programs are never recorded. Password managers found on this machine
          are here already, and Flux additionally honours the markers apps set on a copied password
          whether or not they are on this list.
        </p>
        <EditableList
          label="Excluded apps"
          placeholder="keepass.exe"
          items={config.clipboard_exclude}
          emptyNote="Nothing is excluded, which means only the copy markers protect you."
          normalise={(raw, existing) => {
            // Base names only, lower-cased: the capture service compares the
            // owning window's exe base name, so a full path here would never
            // match anything and would look like a setting that did nothing.
            const name = raw.split(/[\\/]/).pop()?.trim().toLowerCase() ?? "";
            if (!name) return { error: "That is not a program name." };
            if (existing.includes(name)) return { error: `${name} is already excluded.` };
            return { value: name };
          }}
          onChange={(next) => void setExclusions(next)}
        />
      </Card>

      <Card
        title="Stored now"
        action={
          <button
            type="button"
            onClick={() => setClearing(true)}
            className="h-8 rounded-lg border border-[var(--danger)] bg-[var(--danger-soft)] px-3 text-xs text-[var(--danger-text)] transition hover:bg-[var(--danger)]/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          >
            Clear history
          </button>
        }
      >
        <div className="flex flex-col">
          <Readout label="Entries" value={status ? status.items.toLocaleString() : "—"} />
          <Readout label="Pinned" value={status ? status.pinned.toLocaleString() : "—"} />
          <Readout label="On disk" value={status ? formatBytes(status.used_bytes) : "—"} />
          <Readout
            label="Budget"
            value={status ? formatBytes(status.budget_bytes) : formatBytes(config.clipboard_budget_bytes)}
          />
        </div>

        <div className="mt-4">
          {/* ST-4 §4.4: editable 100–10,000, default 10,000, written through
              `clipboard_set_retention`. It reads the *cap*, not the current
              count — a field seeded from how many entries happen to exist is
              not a setting, and that is what it used to show. */}
          <NumberField
            label="Maximum entries"
            value={Math.min(Math.max(config.clipboard_max_items, MIN_ITEMS), MAX_ITEMS)}
            min={MIN_ITEMS}
            max={MAX_ITEMS}
            suffix="entries"
            onCommit={(value) => void setMaxItems(value)}
          />
        </div>
      </Card>

      <AnimatePresence>
        {clearing && (
          <ConfirmDialog
            message={
              // KB-11: the count is in the question, and pinned items are named
              // because they are the ones a user assumes are safe.
              status
                ? `Delete all ${status.items.toLocaleString()} clipboard entries? The ${status.pinned.toLocaleString()} pinned ones go too, and this cannot be undone.`
                : "Delete everything in the clipboard history? Pinned items go too, and this cannot be undone."
            }
            confirmLabel="Delete everything"
            onConfirm={() => void clear()}
            onCancel={() => setClearing(false)}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

export default Clipboard;
