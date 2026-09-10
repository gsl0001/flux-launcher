import { useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";

import { BUTTON_CLASS } from "./controls";
import { useNotify } from "../../lib/notify";
import { report as perfReport } from "../../lib/perf";
import { copyDiagnostics, pickBundlePath, saveDiagnosticsBundle } from "../../lib/commands";

/**
 * ST-16's "Export diagnostics…", as one component used by both pages that
 * offer it (Diagnostics and Privacy).
 *
 * The requirement has three parts and they have to happen in this order:
 *
 *   1. the user picks a path — `save_diagnostics_bundle` takes one, and the
 *      button used to call it without, which failed at runtime every time;
 *   2. the contents are shown in a scrollable preview **before** writing;
 *   3. only then is the file written, and never uploaded (PR-7).
 *
 * The preview is `copy_diagnostics`, and the string it returned is handed back
 * to the writer as the bundle's `diagnostics.md` — so what is on screen and
 * what lands in the zip are one document rather than two readings of the same
 * machine. The zip additionally carries the log files and recent crash files,
 * which the note under the preview says rather than pretending the report is
 * the whole archive.
 *
 * One component rather than two copies for the reason the requirement gives:
 * the same action is offered in two places, and two implementations of "show it
 * before writing it" is one that can quietly stop showing it.
 */

interface BundleExportProps {
  /** The button's label; the two pages word it differently. */
  label: string;
  /** Where the outcome line goes — both pages have their own status region. */
  onOutcome: (message: string) => void;
}

export function BundleExport({ label, onOutcome }: BundleExportProps) {
  const notify = useNotify();
  /** The pending export: a chosen path and the report about to be written. */
  const [pending, setPending] = useState<{ path: string; report: string } | null>(null);
  const [busy, setBusy] = useState(false);
  /**
   * The same latch as `busy`, readable in the tick the click happens in.
   *
   * `busy` is state: it disables the button on the *next* commit, so a second
   * activation raised before that — a double press, Space and Enter landing
   * together — read `false` and opened a second picker over the first. The
   * whole call, the picker included, is behind this.
   */
  const running = useRef(false);

  const begin = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      const path = await pickBundlePath();
      // Cancelled. An answer, not a failure: nothing is said and nothing is
      // written.
      if (!path) return;
      const report = await copyDiagnostics(perfReport());
      setPending({ path, report });
    } catch (e) {
      console.error("flux: could not prepare the diagnostics bundle", e);
      notify(
        typeof e === "string"
          ? `The diagnostics bundle could not be prepared — ${e}`
          : "The diagnostics bundle could not be prepared.",
      );
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const write = async () => {
    if (!pending || running.current) return;
    running.current = true;
    setBusy(true);
    try {
      // The previewed text, not a fresh reading: ST-16's consent is to the
      // bytes on screen, so they are what travels to the writer.
      const written = await saveDiagnosticsBundle(pending.path, pending.report);
      onOutcome(`Diagnostics written to ${written}`);
      setPending(null);
    } catch (e) {
      console.error("flux: could not write the diagnostics bundle", e);
      notify(
        typeof e === "string"
          ? `The diagnostics bundle could not be written — ${e}`
          : "The diagnostics bundle could not be written.",
      );
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  return (
    <>
      <button type="button" disabled={busy} onClick={() => void begin()} className={BUTTON_CLASS}>
        {label}
      </button>

      <AnimatePresence>
        {pending && (
          <motion.div
            // Not a dialog: it is a disclosure inside the page, so it does not
            // trap focus and Esc still means "back to the overlay". The confirm
            // is the button under it.
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="mt-3 w-full rounded-lg border border-white/10 bg-black/30 p-3"
          >
            <p className="text-xs text-[var(--text-secondary)]">
              This is what will be written to{" "}
              <span className="font-mono text-[var(--text-primary)]">{pending.path}</span>. Nothing
              has been written yet, and nothing is ever uploaded.
            </p>
            <pre
              aria-label="Diagnostics bundle contents"
              tabIndex={0}
              className="flux-scroll mt-2 max-h-64 whitespace-pre-wrap break-words rounded border border-white/10 bg-black/40 p-2 font-mono text-xs text-[var(--text-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              style={{ overflow: "auto" }}
            >
              {pending.report}
            </pre>
            <p className="mt-2 text-xs text-[var(--text-tertiary)]">
              The zip carries this report as <span className="font-mono">diagnostics.md</span>, plus
              your log files and any crash files from the last seven days — all with the same
              redaction already applied.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void write()}
                className={BUTTON_CLASS}
              >
                Write the file
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setPending(null)}
                className={BUTTON_CLASS}
              >
                Cancel
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

export default BundleExport;
