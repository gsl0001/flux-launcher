import {
  priorWindow,
  snippetsCopy,
  snippetsExpand,
  snippetsList,
  snippetsNeedsFill,
  type ExpandOutcome,
  type Snippet,
} from "../commands";
import { hideAndSettle } from "../hide";
import { keyFor } from "../kinds";
import { editSnippetInSettings } from "../openView";
import type { ResultSource, RowFields } from "./types";

/**
 * The `snippet` kind's source (SI-16, SI-17).
 *
 * Snippets join the general pool where clipboard entries do not, and SI-17 says
 * why: there are tens of them, they are named artefacts the user created, and
 * they carry launch history. So this is an ordinary `ResultSource` with no
 * mode, no prefix and no `minQueryLength` — a snippet is found by typing its
 * name, exactly like an app.
 */

/** SI-17's `snip:<id>` — stable across renames, the same rule `cmd:` follows. */
export const snippetKey = (id: string) => keyFor("snippet", id);

/**
 * SI-17: the first line of the expansion, capped, plus the trigger when there
 * is one.
 *
 * The *unresolved* body is what is shown. A subtitle that resolved
 * `{clipboard}` would change as the user copied things, and a list whose rows
 * rewrite themselves between keystrokes is a list you cannot read; the
 * placeholder is also the more useful thing to see, because it is what the
 * snippet *is*.
 */
export const SUBTITLE_CAP = 90;

export function snippetSubtitle(snippet: Snippet): string {
  const firstLine = snippet.body.split(/\r?\n/, 1)[0] ?? "";
  const preview =
    firstLine.length > SUBTITLE_CAP ? `${firstLine.slice(0, SUBTITLE_CAP - 1)}…` : firstLine;
  // The trigger leads when there is no body to preview, so an empty snippet
  // still says what fires it rather than showing a blank line.
  if (!preview) return snippet.trigger;
  return snippet.trigger ? `${preview} · ${snippet.trigger}` : preview;
}

/** SI-17: the title is the snippet's name, falling back to its trigger. */
export const snippetTitle = (snippet: Snippet): string =>
  snippet.name.trim() || snippet.trigger;

/**
 * SI-16's weights: **name and trigger both at full weight**, taking the better
 * of the two.
 *
 * The same `max`-of-fields shape SI-23 uses for windows and for the same
 * reason: a trigger typed in full is an exact match, which is what makes `;sig`
 * collapse to a single row under SI-70, and a name typed in full has to be an
 * exact match too or searching by name would always lose to searching by
 * trigger.
 */
export const NAME_WEIGHT = 1;
export const TRIGGER_WEIGHT = 1;

/** What the row's verbs need. Injected so the source is testable with no
 *  bridge, the same shape `ActionDeps` uses. */
export interface SnippetDeps {
  list(): Promise<Snippet[]>;
  expand(id: string, fills: Record<string, string>, hwnd: number): Promise<ExpandOutcome>;
  copy(id: string, fills: Record<string, string>): Promise<ExpandOutcome>;
  /** SN-3's remaining placeholders, asked before anything is injected. */
  needsFill(id: string, fills: Record<string, string>): Promise<string[]>;
  /** FR-1's record, read before the hide clears it. */
  priorWindow(): Promise<number | null>;
  /** FR-2 step 1, awaited to `HIDE_SETTLED_EVENT`. */
  hide(): Promise<void>;
  /** Asked for one named fill (SN-3, SN-9). Resolving to `null` cancels. */
  promptFill?(name: string, snippet: Snippet): Promise<string | null>;
  /** SI-17's `Shift+Enter`: Settings → Snippets, opened on this one (ST-9). */
  editInSettings(id: string): void | Promise<void>;
}

const REAL: SnippetDeps = {
  list: snippetsList,
  expand: snippetsExpand,
  copy: (id, fills) => snippetsCopy(id, fills),
  needsFill: snippetsNeedsFill,
  priorWindow,
  hide: hideAndSettle,
  editInSettings: editSnippetInSettings,
};

/**
 * SN-9's Enter, with the named-fill loop around it.
 *
 * The backend answers `needsFill` rather than erroring, so this asks for one
 * name at a time — in the order the backend listed them, which is order of
 * first appearance — and calls again with what it has. Without a `promptFill`
 * the loop is not entered at all and the caller is told what is missing, which
 * is the honest failure for a host that has nowhere to ask.
 */
/**
 * How many times `runWithFills` will go round before giving up.
 *
 * Bounded rather than `while (true)`: a backend that kept asking for the same
 * name would otherwise spin forever behind a modal the user cannot dismiss. A
 * body needing more than this many distinct fills is not a snippet.
 */
const MAX_FILL_ROUNDS = 32;

async function runWithFills(
  snippet: Snippet,
  deps: SnippetDeps,
  call: (id: string, fills: Record<string, string>) => Promise<ExpandOutcome>,
): Promise<void> {
  const fills: Record<string, string> = {};
  for (let round = 0; round < MAX_FILL_ROUNDS; round++) {
    const outcome = await call(snippet.id, fills);
    switch (outcome.outcome) {
      case "expanded":
      case "copied":
        return;
      case "excluded":
        throw new Error(outcome.reason);
      case "needsFill": {
        const next = outcome.names.find((name) => !(name in fills));
        if (next === undefined) {
          throw new Error(`${snippetTitle(snippet)} is still missing a value.`);
        }
        if (!deps.promptFill) {
          throw new Error(
            `${snippetTitle(snippet)} needs a value for {${next}}; open it in Settings to fill it in.`,
          );
        }
        const value = await deps.promptFill(next, snippet);
        // Cancelling is not a failure — the user changed their mind.
        if (value === null) return;
        fills[next] = value;
        break;
      }
    }
  }
  throw new Error(`${snippetTitle(snippet)} asked for too many values.`);
}

/**
 * SN-3's fill loop, run **before** anything is injected.
 *
 * `null` means the user cancelled, which is not a failure. Asking is a
 * question put to a person looking at the overlay, so it has to finish while
 * the overlay is still on screen — which is why this is a separate pass over
 * `needsFill` rather than a loop around `expand`.
 */
async function collectFills(
  snippet: Snippet,
  deps: SnippetDeps,
): Promise<Record<string, string> | null> {
  const fills: Record<string, string> = {};
  // Bounded rather than `while (true)`: a backend that kept asking for the same
  // name would otherwise spin forever behind a modal the user cannot dismiss.
  // A body needing more than this many distinct fills is not a snippet.
  for (let round = 0; round <= 32; round++) {
    const names = await deps.needsFill(snippet.id, fills);
    if (names.length === 0) return fills;
    const next = names.find((name) => !(name in fills));
    if (next === undefined) {
      throw new Error(`${snippetTitle(snippet)} is still missing a value.`);
    }
    if (!deps.promptFill) {
      throw new Error(
        `${snippetTitle(snippet)} needs a value for {${next}}; open it in Settings to fill it in.`,
      );
    }
    const value = await deps.promptFill(next, snippet);
    // Cancelling is not a failure — the user changed their mind.
    if (value === null) return null;
    fills[next] = value;
  }
  throw new Error(`${snippetTitle(snippet)} asked for too many values.`);
}

/**
 * SN-9's Enter, in FR-2's order: fills, read the target, hide, inject.
 *
 * Reading the target before the hide is the load-bearing part. `hide()` clears
 * FR-1's record — that is what stops a later path typing into the window of a
 * showing that ended minutes ago — so the handle has to be in hand first. The
 * clipboard's paste is the same four steps in the same order; see
 * `clips.ts`.
 *
 * Everything after the hide has no surface left to report on, so Rust raises it
 * through the tray and the queued strip (FR-4) rather than relying on the
 * rejection that reaches a dead overlay.
 */
async function expandIntoPrior(snippet: Snippet, deps: SnippetDeps): Promise<void> {
  const fills = await collectFills(snippet, deps);
  if (fills === null) return;
  const target = await deps.priorWindow();
  await deps.hide();
  const outcome = await deps.expand(snippet.id, fills, target ?? 0);
  if (outcome.outcome === "excluded") throw new Error(outcome.reason);
}

/**
 * The source itself.
 *
 * `deps` is optional so the shipped registration is one line and the tests get
 * a pool with no bridge in it.
 */
/**
 * SI-84's cheap match fields, cached per snippet.
 *
 * SI-16: both fields at full weight, best-of. A snippet with no trigger
 * contributes one field rather than an empty one, which would match every query
 * at zero cost.
 */
const snippetFieldCache = new WeakMap<Snippet, RowFields>();

function snippetFields(snippet: Snippet): RowFields {
  let fields = snippetFieldCache.get(snippet);
  if (fields === undefined) {
    fields = snippet.trigger
      ? {
          searchText: [snippetTitle(snippet), snippet.trigger],
          weights: [NAME_WEIGHT, TRIGGER_WEIGHT],
        }
      : { searchText: [snippetTitle(snippet)], weights: [NAME_WEIGHT] };
    snippetFieldCache.set(snippet, fields);
  }
  return fields;
}

export function snippetSource(
  snippets?: Snippet[],
  deps: Partial<SnippetDeps> = {},
): ResultSource<Snippet> {
  const resolved: SnippetDeps = { ...REAL, ...deps };
  return {
    kind: "snippet",
    synchronous: true,

    // An array passed in is used as-is; otherwise the store is asked. Both
    // shapes exist because the overlay already holds the list for its editor,
    // and a source that re-fetched per epoch would be a bridge round-trip on
    // every keystroke (SI-85).
    load: async () => snippets ?? (await resolved.list()),

    fields: snippetFields,

    toResult: (snippet) => ({
      key: snippetKey(snippet.id),
      kind: "snippet",
      title: snippetTitle(snippet),
      subtitle: snippetSubtitle(snippet),
      ...snippetFields(snippet),
      // SI-16 into SI-70: typing the trigger in full is as precise as typing
      // the name in full, so it collapses the list the same way.
      exact: snippet.trigger ? [snippet.trigger] : undefined,
      primary: () => expandIntoPrior(snippet, resolved),
      // KB-8 / SI-17: `Ctrl+Enter` copies the expansion and `Shift+Enter` opens
      // the snippet in Settings.
      //
      // `keepOpen: true` is what ST-9 asks for and it is load-bearing here, not
      // incidental: Settings is a view of this same window, so a row that let
      // the pool hide the overlay would take the editor down with it.
      alternates: {
        shift: {
          label: "Edit in Settings",
          run: async () => {
            await resolved.editInSettings(snippet.id);
          },
        },
        ctrl: {
          label: "Copy expansion",
          run: async () => {
            await runWithFills(snippet, resolved, resolved.copy);
            // The row is `keepOpen`, because Enter hides on its own schedule
            // (FR-2 step 1 is inside `expandIntoPrior`). So this verb closes
            // the overlay itself rather than leaving it up on a copy that has
            // already happened.
            await resolved.hide();
          },
        },
      },
      // `keepOpen` because both verbs put the overlay away themselves: the
      // expansion has to hide *before* it takes the foreground back (FR-2), and
      // the copy hides after its write lands. A second hide from the pool would
      // announce a visibility change for a window that is already down.
      meta: { glyph: "snippet", keepOpen: true },
    }),
  };
}

export default snippetSource;
