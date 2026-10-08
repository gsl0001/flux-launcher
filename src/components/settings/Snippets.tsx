import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence } from "framer-motion";

import Card from "../Card";
import ConfirmDialog from "../ConfirmDialog";
import { BUTTON_CLASS, EditableList, FIELD_CLASS, SwitchRow } from "./controls";
import { useNotify } from "../../lib/notify";
import {
  snippetsDelete,
  pickSnippetsExportPath,
  snippetsImport,
  snippetsList,
  snippetsTerminalPreset,
  snippetsUpsert,
  writeSnippetsExport,
  type FluxConfig,
  type Snippet,
} from "../../lib/commands";
import { takeSettingsSnippet } from "../../lib/openView";
import type { UseConfig } from "../../lib/useConfig";

/**
 * Settings → Snippets (05, §4.5) — ST-9's two-pane editor.
 *
 * The list is on the left and one snippet's fields on the right, because that
 * is the shape of the job: you scan for the one you want and then edit it, and
 * a single-pane list that expands a row in place loses the scan the moment the
 * body is open.
 *
 * Edits are staged in a draft and written on Save rather than on every
 * keystroke. This is the one page in Settings that does not apply live, and
 * deliberately: a snippet body is prose being typed, and a store write per
 * character would both thrash the file and make "collides with another trigger"
 * fire on every prefix of a trigger the user is halfway through.
 */

/** SN-3's placeholders, with the one-line explanation the editor shows. */
const PLACEHOLDERS: Array<{ token: string; means: string }> = [
  { token: "{cursor}", means: "where the caret lands afterwards" },
  { token: "{clipboard}", means: "whatever is on the clipboard now" },
  { token: "{date:yyyy-MM-dd}", means: "today, in that format" },
  { token: "{name}", means: "asks you for it, once, before expanding" },
];

/** A new snippet's blank, so "New" and "edit" go through one code path. */
const blank = (): Snippet => ({
  id: "",
  trigger: "",
  name: "",
  body: "",
  case_sensitive: false,
  word_boundary: true,
  enabled: true,
  created_ms: 0,
  last_used_ms: 0,
  use_count: 0,
});

/**
 * ST-10's rule, as a pure function so both its cases have a unit test.
 *
 * A trigger that collides with an existing one is refused and the message names
 * the snippet that owns it. A trigger that is a strict *prefix* of another is
 * allowed — the longer one wins at match time — so only an exact collision is
 * an error here.
 */
/**
 * SN-2: "Trigger length is bounded: 2–32 characters, no whitespace", and its
 * acceptance asks for **distinct messages** for the three ways it can fail.
 *
 * Distinct rather than one restatement of the rule, because the three are
 * different mistakes: too short is usually a typo, whitespace is a
 * misunderstanding of what a trigger is (SN-6 matches against a keystroke
 * buffer that a space terminates), and too long is a body pasted into the wrong
 * field. One combined message leaves the user re-reading the rule to work out
 * which half they broke.
 *
 * An empty trigger is not an error: SN-9's overlay path is a complete feature
 * without one, and the editor says so beside the field.
 */
export function triggerProblem(trigger: string): string | null {
  const value = trigger.trim();
  if (!value) return null;
  if (/\s/.test(value)) return "A trigger cannot contain spaces — Flux matches it as you type.";
  if (value.length < 2) return "A trigger is at least 2 characters; a single one would fire constantly.";
  // Counted in code points, not UTF-16 units, so an emoji trigger is not
  // refused at 16 characters for being two units each.
  if ([...value].length > 32) return "A trigger is at most 32 characters.";
  return null;
}

export function triggerCollision(
  trigger: string,
  caseSensitive: boolean,
  self: string,
  all: Snippet[],
): string | null {
  const wanted = caseSensitive ? trigger : trigger.toLowerCase();
  if (!wanted) return null;
  const clash = all.find((s) => {
    if (s.id === self) return false;
    const theirs = s.case_sensitive || caseSensitive ? s.trigger : s.trigger.toLowerCase();
    return theirs === wanted;
  });
  return clash ? `${clash.name || clash.trigger} already uses that trigger.` : null;
}

/** SN-3's preview: what will actually be typed, placeholders resolved. */
export function previewBody(body: string, now: Date = new Date()): string {
  return body
    .replace(/\{date:([^}]*)\}/g, (_, fmt: string) =>
      fmt
        .replace(/yyyy/g, String(now.getFullYear()))
        .replace(/MM/g, String(now.getMonth() + 1).padStart(2, "0"))
        .replace(/dd/g, String(now.getDate()).padStart(2, "0"))
        .replace(/HH/g, String(now.getHours()).padStart(2, "0"))
        .replace(/mm/g, String(now.getMinutes()).padStart(2, "0")),
    )
    .replace(/\{clipboard\}/g, "…what is on the clipboard…")
    .replace(/\{cursor\}/g, "|");
}

interface SnippetsProps {
  config: FluxConfig;
  update: UseConfig["update"];
}

export function Snippets({ config, update }: SnippetsProps) {
  const notify = useNotify();
  const [all, setAll] = useState<Snippet[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<Snippet | null>(null);
  const [filter, setFilter] = useState("");
  const [deleting, setDeleting] = useState<Snippet | null>(null);
  const [importReport, setImportReport] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  /** The same latch `BundleExport` uses: a double press must not open two
   *  pickers over one another. Readable in the tick the click happens in,
   *  which state is not. */
  const exporting = useRef(false);

  const reload = useCallback(async () => {
    try {
      setAll(await snippetsList());
    } catch (e) {
      console.error("flux: could not read the snippets", e);
      notify("The snippets could not be read.");
    }
  }, [notify]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return all;
    return all.filter(
      (s) =>
        s.name.toLowerCase().includes(needle) ||
        s.trigger.toLowerCase().includes(needle) ||
        s.body.toLowerCase().includes(needle),
    );
  }, [all, filter]);

  const open = (snippet: Snippet) => {
    setSelected(snippet.id);
    setDraft({ ...snippet });
  };

  /**
   * SI-17 / KB-8: the row this page was opened *on*.
   *
   * `Shift+Enter` on a snippet in the overlay stages an id and swaps the view;
   * this is the other end. Taken once, on mount, and then held in a ref rather
   * than read again — the list arrives a tick later, and re-reading the cell
   * would find it empty by then. Applied when the list lands, because there is
   * no row to scroll to until there is a list.
   *
   * The filter is cleared first: a page arriving with a filter that hides the
   * snippet the user just asked to edit would look like the deep link failed.
   */
  const deepLink = useRef<string | null>(null);
  const rows = useRef(new Map<string, HTMLButtonElement | null>());
  useEffect(() => {
    deepLink.current = takeSettingsSnippet();
  }, []);
  useEffect(() => {
    const id = deepLink.current;
    if (!id || all.length === 0) return;
    deepLink.current = null;
    const wanted = all.find((snippet) => snippet.id === id);
    if (!wanted) {
      // Deleted between the keystroke and the page. The editor is still where
      // the user asked to be, so this says what happened rather than failing.
      notify("That snippet is no longer there.");
      return;
    }
    setFilter("");
    open(wanted);
    const row = rows.current.get(id);
    // Focus, not only scroll: the user arrived here with the keyboard and the
    // next key they press has to address the row they asked for (AX-8).
    // Optional call: jsdom lays nothing out and has no `scrollIntoView`, and
    // the focus below is the half that actually matters.
    row?.scrollIntoView?.({ block: "nearest" });
    row?.focus();
  }, [all, notify]);

  // The length rules first: a 33-character trigger that also collides should be
  // told the thing the user can act on, and shortening it is that thing.
  const problem = draft ? (triggerProblem(draft.trigger) ??
    triggerCollision(draft.trigger.trim(), draft.case_sensitive, draft.id, all)) : null;

  const save = async () => {
    // SN-2 and SN-10 are both refused inline, beside the field, rather than
    // trimmed into something the user did not type — the message is already on
    // screen by the time Save is reachable, so there is nothing to announce.
    if (!draft || problem) return;
    const trigger = draft.trigger.trim();
    try {
      const saved = await snippetsUpsert({ ...draft, trigger, name: draft.name.trim() });
      await reload();
      open(saved);
    } catch (e) {
      console.error("flux: could not save the snippet", e);
      notify(typeof e === "string" ? e : "The snippet could not be saved.");
    }
  };

  const remove = async (snippet: Snippet) => {
    setDeleting(null);
    try {
      await snippetsDelete(snippet.id);
      if (selected === snippet.id) {
        setSelected(null);
        setDraft(null);
      }
      await reload();
    } catch (e) {
      console.error("flux: could not delete the snippet", e);
      notify("The snippet could not be deleted.");
    }
  };

  /** ST-12: import from Espanso YAML or Flux's own JSON. Rust sniffs which. */
  const importFile = async (chosen: File) => {
    let text: string;
    try {
      text = await chosen.text();
    } catch (e) {
      console.error("flux: could not read the import file", e);
      notify("That file could not be read.");
      return;
    }
    try {
      const report = await snippetsImport(text);
      await reload();
      const notes = report.notes.length
        ? ` ${report.notes.length} needed a note: ${report.notes
            .slice(0, 3)
            .map((n) => `${n.trigger} — ${n.note}`)
            .join("; ")}${report.notes.length > 3 ? "…" : ""}`
        : "";
      setImportReport(
        `Added ${report.imported}, skipped ${report.skipped} that collided.${notes}`,
      );
    } catch (e) {
      // ST-12: a file of the wrong shape is refused with a named reason and
      // writes nothing. Rust's reason is shown verbatim.
      setImportReport(null);
      notify(typeof e === "string" ? e : "That file is not an Espanso or Flux snippet export.");
    }
  };

  /**
   * ST-12's export: a save dialog and a Rust write, the same shape the
   * diagnostics bundle uses.
   *
   * It was a blob URL, a synthetic link click and a `revokeObjectURL` in the
   * same tick — which races the WebView's own fetch of the blob, so the file
   * arrived or silently did not depending on scheduling. A picker is also the
   * honest shape: the user says where their snippets go.
   *
   * A cancelled picker writes nothing and says nothing, because cancelling is
   * an answer rather than a failure.
   */
  const exportAll = async () => {
    if (exporting.current) return;
    exporting.current = true;
    try {
      const path = await pickSnippetsExportPath();
      if (!path) return;
      const written = await writeSnippetsExport(path);
      setImportReport(`Snippets written to ${written}`);
    } catch (e) {
      console.error("flux: could not export the snippets", e);
      notify(
        typeof e === "string"
          ? `The snippets could not be exported — ${e}`
          : "The snippets could not be exported.",
      );
    } finally {
      exporting.current = false;
    }
  };

  const applyTerminalPreset = async () => {
    try {
      const exes = await snippetsTerminalPreset();
      const merged = Array.from(new Set([...config.snippets_exclude, ...exes]));
      await update({ snippets_exclude: merged });
    } catch (e) {
      console.error("flux: could not read the terminal preset", e);
      notify("The terminal list could not be read.");
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {/* SN-8's one-screen explanation. It sits above the editor because it is
          the thing a user has to decide before any of this matters, and because
          a launcher that silently installs a global keyboard hook deserves the
          reputation it would get. */}
      <Card title="Typed triggers">
        <SwitchRow
          title="Expand snippets as I type"
          description="Off by default. With it on, Flux watches your typing for a snippet's trigger and replaces it — anywhere in Windows, not only in the overlay. It does that with a keyboard hook that holds the last 64 characters in memory and never stores them, never writes them to disk and never sends them anywhere. With it off, the hook is not installed at all and snippets still work from the overlay."
          checked={config.snippets_expand_enabled}
          onToggle={() =>
            void update({ snippets_expand_enabled: !config.snippets_expand_enabled })
          }
        />

        <div className="mt-5 border-t border-white/10 pt-4">
          <div className="mb-2 flex items-center justify-between gap-3">
            <p className="text-sm text-[var(--text-primary)]">
              {config.snippets_exclude_is_allowlist ? "Expand only in" : "Never expand in"}
            </p>
            <button type="button" onClick={() => void applyTerminalPreset()} className={BUTTON_CLASS}>
              Add terminals
            </button>
          </div>
          <p className="mb-3 text-xs text-[var(--text-secondary)]">
            {config.snippets_exclude_is_allowlist
              ? "Expansion fires in these programs and nowhere else. An empty list therefore means nowhere."
              : "Expansion never fires in these programs; the trigger is typed literally. Terminals are not here by default."}
          </p>
          <EditableList
            label="Snippet exclusions"
            placeholder="wt.exe"
            items={config.snippets_exclude}
            emptyNote={
              config.snippets_exclude_is_allowlist
                ? "Empty allow-list — expansion fires nowhere."
                : "Expansion fires everywhere."
            }
            normalise={(raw, existing) => {
              const name = raw.split(/[\\/]/).pop()?.trim().toLowerCase() ?? "";
              if (!name) return { error: "That is not a program name." };
              if (existing.includes(name)) return { error: `${name} is already on the list.` };
              return { value: name };
            }}
            onChange={(snippets_exclude) => void update({ snippets_exclude })}
          />
          <div className="mt-3">
            <SwitchRow
              title="Treat that list as an allow-list"
              description="Reverses it: expansion fires only in the programs named above."
              checked={config.snippets_exclude_is_allowlist}
              onToggle={() =>
                void update({
                  snippets_exclude_is_allowlist: !config.snippets_exclude_is_allowlist,
                })
              }
            />
          </div>
        </div>
      </Card>

      <Card
        title="Snippets"
        action={
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => void exportAll()} className={BUTTON_CLASS}>
              Export…
            </button>
            <button type="button" onClick={() => file.current?.click()} className={BUTTON_CLASS}>
              Import…
            </button>
            <button
              type="button"
              onClick={() => {
                setSelected(null);
                setDraft(blank());
              }}
              className={BUTTON_CLASS}
            >
              New
            </button>
          </div>
        }
      >
        <input
          ref={file}
          type="file"
          accept=".yml,.yaml,.json"
          aria-label="Import snippets from a file"
          className="sr-only"
          onChange={(e) => {
            const chosen = e.target.files?.[0];
            e.target.value = "";
            if (chosen) void importFile(chosen);
          }}
        />

        <p role="status" className="mb-3 text-xs text-[var(--text-secondary)] empty:hidden">
          {importReport ?? ""}
        </p>

        <div className="grid gap-4 lg:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] lg:items-start">
          <div className="flex min-w-0 flex-col gap-2">
            <input
              type="search"
              value={filter}
              aria-label="Search snippets"
              placeholder="Search snippets"
              onChange={(e) => setFilter(e.target.value)}
              className={FIELD_CLASS}
            />
            {shown.length === 0 ? (
              <p className="text-xs text-[var(--text-tertiary)]">
                {all.length === 0 ? "No snippets yet." : "Nothing matches that."}
              </p>
            ) : (
              <ul aria-label="Snippets" className="flex flex-col gap-1">
                {shown.map((snippet) => (
                  <li key={snippet.id}>
                    <button
                      type="button"
                      ref={(el) => {
                        rows.current.set(snippet.id, el);
                      }}
                      aria-current={selected === snippet.id ? "true" : undefined}
                      onClick={() => open(snippet)}
                      className={`flex w-full min-h-[2.5rem] flex-col rounded-lg px-3 py-1.5 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] ${
                        selected === snippet.id
                          ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                          : "text-[var(--text-secondary)] hover:bg-white/10"
                      }`}
                    >
                      <span className="truncate text-sm">{snippet.name || snippet.trigger}</span>
                      <span className="truncate font-mono text-xs text-[var(--text-tertiary)]">
                        {snippet.trigger || "overlay only"}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {draft ? (
            <div className="flex min-w-0 flex-col gap-3">
              <label className="flex flex-col gap-1.5">
                <span className="text-sm text-[var(--text-primary)]">Name</span>
                <input
                  type="text"
                  value={draft.name}
                  placeholder="Signature"
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  className={FIELD_CLASS}
                />
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="text-sm text-[var(--text-primary)]">Trigger</span>
                <input
                  type="text"
                  value={draft.trigger}
                  placeholder="sig"
                  aria-invalid={problem ? true : undefined}
                  onChange={(e) => setDraft({ ...draft, trigger: e.target.value })}
                  className={`${FIELD_CLASS} font-mono`}
                />
                <span className="text-xs text-[var(--text-secondary)]">
                  2 to 32 characters, no spaces. Leave it empty for a snippet you only reach from
                  the overlay. A trigger that is the start of a longer one is fine — the longer one
                  wins.
                </span>
                {/* Present before it has anything to say, so the refusal is
                    announced rather than inserted. */}
                <span role="alert" className="text-xs text-red-300 empty:hidden">
                  {problem ?? ""}
                </span>
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="text-sm text-[var(--text-primary)]">Body</span>
                <textarea
                  rows={6}
                  value={draft.body}
                  onChange={(e) => setDraft({ ...draft, body: e.target.value })}
                  className="flux-scroll rounded-lg border border-white/10 bg-black/25 p-3 font-mono text-sm text-[var(--text-primary)] focus-visible:border-white/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
                />
              </label>

              <div className="rounded-lg border border-white/10 bg-black/20 p-3">
                <p className="mb-1.5 text-xs text-[var(--text-secondary)]">Placeholders</p>
                <ul className="flex flex-col gap-0.5">
                  {PLACEHOLDERS.map((p) => (
                    <li key={p.token} className="text-xs text-[var(--text-tertiary)]">
                      <code className="font-mono text-[var(--text-secondary)]">{p.token}</code> —{" "}
                      {p.means}
                    </li>
                  ))}
                </ul>
              </div>

              <div className="rounded-lg border border-white/10 bg-black/20 p-3">
                <p className="mb-1.5 text-xs text-[var(--text-secondary)]">What will be typed</p>
                <pre className="flux-scroll max-h-32 overflow-auto whitespace-pre-wrap break-words font-mono text-xs text-[var(--text-primary)]">
                  {previewBody(draft.body) || " "}
                </pre>
              </div>

              <div className="flex flex-col gap-3 border-t border-white/10 pt-3">
                <SwitchRow
                  title="Enabled"
                  checked={draft.enabled}
                  onToggle={() => setDraft({ ...draft, enabled: !draft.enabled })}
                />
                <SwitchRow
                  title="Match the trigger's capitals"
                  checked={draft.case_sensitive}
                  onToggle={() => setDraft({ ...draft, case_sensitive: !draft.case_sensitive })}
                />
                <SwitchRow
                  title="Only after a word boundary"
                  description="So `addr` inside `readdress` does not fire."
                  checked={draft.word_boundary}
                  onToggle={() => setDraft({ ...draft, word_boundary: !draft.word_boundary })}
                />
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void save()}
                  disabled={problem !== null}
                  className="flux-btn flux-btn-primary h-9 rounded-lg border border-[var(--accent)] bg-[var(--accent-soft)] px-4 text-xs text-[var(--text-primary)] transition hover:bg-[var(--accent-glow)] disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
                >
                  Save
                </button>
                {draft.id && (
                  <button
                    type="button"
                    onClick={() => setDeleting(draft)}
                    className="h-9 rounded-lg border border-[var(--danger)] bg-[var(--danger-soft)] px-3 text-xs text-[var(--danger-text)] transition hover:bg-[var(--danger)]/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
                  >
                    Delete
                  </button>
                )}
              </div>
            </div>
          ) : (
            <p className="text-xs text-[var(--text-tertiary)]">
              Pick a snippet to edit it, or press New.
            </p>
          )}
        </div>
      </Card>

      <AnimatePresence>
        {deleting && (
          <ConfirmDialog
            message={`Delete "${deleting.name || deleting.trigger}"? This cannot be undone.`}
            confirmLabel="Delete"
            onConfirm={() => void remove(deleting)}
            onCancel={() => setDeleting(null)}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

export default Snippets;
