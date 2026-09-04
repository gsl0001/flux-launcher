// @vitest-environment jsdom
//
// KB-13 and KB-15: what a screen reader says, for the sequence KB-13 names and
// for one outcome of each class KB-15 lists.
//
// The expectation is `docs/a11y/transcript-kb13.md` and
// `transcript-kb15.md`, compared with this run: the assertions below pin the
// lines that carry a requirement — the suffix order of AX-7, the wording of an
// outcome — and the documents carry the rest, so a change in what Flux says
// shows up as a diff a person can read rather than as a wall of string
// comparisons.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import SearchBar, { COUNT_MS } from "./SearchBar";
import { MotionProvider } from "../lib/MotionProvider";
import { capture, transcriptDrift, transcriptMarkdown, type Line } from "../lib/a11y/transcript";
import { resetCopySink } from "../lib/sources/shell";
import { windowFixture } from "../lib/__fixtures__/window";
import type { AppEntry, RecentFile, WindowInfo } from "../lib/commands";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string) => {
    if (cmd === "list_windows") return [];
    if (cmd === "switch_to_window") return { outcome: "focused", steps: 1 };
    if (cmd === "prior_window") return 21;
    return null;
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("../lib/hide", () => ({
  default: () => {},
  hideAndSettle: async () => {},
  HIDE_SETTLED_EVENT: "flux:hide-settled",
}));
vi.mock("../lib/notify", () => ({ useNotify: () => () => {} }));
vi.mock("../lib/RefreshProvider", () => ({ useRefresh: () => 0, useVisibility: () => true }));

const apps: AppEntry[] = [
  {
    name: "Visual Studio Code",
    path: "C:\\code.lnk",
    target: "C:\\Program Files\\Code\\code.exe",
    icon: null,
    kind: "win32",
  },
];
const recents: RecentFile[] = [
  {
    name: "code-notes.md",
    path: "C:\\Users\\me\\Docs\\code-notes.md",
    icon: null,
    kind: "file",
    last_used_ms: 0,
  },
];
const windows: WindowInfo[] = [
  windowFixture({ hwnd: 21, title: "code-notes.md - Code", exe_name: "code", minimized: true }),
];

/** Under the jsdom environment `import.meta.url` is not a file URL, so the
 *  documents are addressed from the project root vitest already runs in. */
const doc = (name: string) => join(process.cwd(), "docs", "a11y", name);

function show(query: string, over: Partial<Parameters<typeof SearchBar>[0]> = {}) {
  return render(
    <MotionProvider name="instant">
      <SearchBar
        apps={apps}
        commands={[]}
        recents={recents}
        windows={windows}
        usage={{}}
        indexing={false}
        query={query}
        onQueryChange={() => {}}
        addMode={false}
        onPin={() => {}}
        onOpenSettings={() => {}}
        inputRef={createRef<HTMLInputElement>()}
        {...over}
      />
    </MotionProvider>,
  );
}

const input = () => screen.getByRole("combobox");

/**
 * Compared, not written. This file used to write both documents as a side
 * effect of running, which made `vitest --watch` rewrite them on every
 * keystroke and made drift impossible to fail on: the run that would have
 * noticed had already fixed it. `npm run a11y:docs` writes them now, by
 * driving this file with `FLUX_WRITE_A11Y_DOCS=1`.
 */
function agreesWithTheCheckedInDocument(name: string, contents: string) {
  const drift = transcriptDrift(doc(name), contents);
  expect(drift.at, drift.message).toBe(-1);
  expect(drift.have, drift.message).toBe(drift.want);
}

beforeEach(() => {
  Object.assign(navigator, { clipboard: { writeText: async () => {} } });
  // `SearchBar` installs its own copy sink into a module global and puts the
  // previous one back on unmount; a render that does not unmount cleanly would
  // leave it pointing at a torn-down test.
  resetCopySink();
});

afterEach(cleanup);

describe("KB-13: the recorded sequence", () => {
  it("reads the field, then the rows, then the preview and back", async () => {
    // The sequence KB-13 names: `hotkey → c o d e → ↓ ↓ → Space → Esc → Esc`.
    // The query is a prop here, so "typing" is the prop changing — which is
    // exactly what the field does under a real keystroke.
    const lines: Line[] = [];
    const preview = { open: false };
    const view = show("", {
      previewOpen: preview.open,
      onPreviewChange: () => {},
    });
    lines.push(capture(view.container, "Hotkey — the overlay appears"));

    view.rerender(
      <MotionProvider name="instant">
        <SearchBar
          apps={apps}
          commands={[]}
          recents={recents}
          windows={windows}
          usage={{}}
          indexing={false}
          query="code"
          onQueryChange={() => {}}
          addMode={false}
          onPin={() => {}}
          onOpenSettings={() => {}}
          inputRef={createRef<HTMLInputElement>()}
          previewOpen={false}
          onPreviewChange={() => {}}
        />
      </MotionProvider>,
    );
    await waitFor(() => expect(screen.queryAllByRole("option").length).toBeGreaterThan(1));
    // The count is debounced, so the transcript waits for it exactly as a
    // listener would.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, COUNT_MS + 30));
    });
    lines.push(capture(view.container, 'Types "code"'));

    fireEvent.keyDown(input(), { key: "ArrowDown" });
    lines.push(capture(view.container, "Down"));
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    lines.push(capture(view.container, "Down again"));

    fireEvent.keyDown(input(), { key: "Escape" });
    lines.push(capture(view.container, "Esc"));

    // Every line has a field label, which is the mode the user is in — KB-14's
    // half of this — and the two arrowed lines name a row.
    expect(lines[0].field).toBe("Search apps, files and tools");
    expect(lines[1].said).toMatch(/^\d+ results?$/);
    expect(lines[2].option).not.toBe("");
    expect(lines[3].option).not.toBe(lines[2].option);

    agreesWithTheCheckedInDocument(
      "transcript-kb13.md",
      transcriptMarkdown(
        "Screen-reader transcript — KB-13",
        [
          "Generated by `src/components/SearchBar.transcript.test.tsx`. It records",
          "what the accessible name of the field and of the highlighted row are, and",
          "what the polite live region holds, after each step of the sequence KB-13",
          "names. It is the automated half of that requirement; hearing it on NVDA",
          "and on Narrator stays in the manual matrix.",
          "",
          "A row's name is AX-7's `{name}, {kind}, {detail}` plus its state suffixes,",
          "in AX-7's order: minimized, group count, elevated, off-screen, stale,",
          "previewable.",
          "",
          "The sequence's `Space` — open the preview — and the Esc that closes it",
          "again are driven in `src/views/Overlay.escape.test.tsx` instead: the panel",
          "is a sibling of the search card and is owned by the view, so opening it",
          "here would mean a stand-in for the owner rather than the owner.",
        ].join("\n"),
        lines,
      ),
    );
  });
});

describe("KB-15: one transcript per outcome class", () => {
  it("says what happened, once, politely", async () => {
    const lines: Line[] = [];

    // Copy — the row stays, the overlay stays, and one word says so.
    const copied = show("code-notes");
    await waitFor(() => expect(screen.queryAllByRole("option").length).toBeGreaterThan(0));
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    fireEvent.keyDown(input(), { key: "c", ctrlKey: true });
    await waitFor(() => expect(capture(copied.container, "").said).toBe("Copied."));
    lines.push(capture(copied.container, "Ctrl+C on a file row"));
    cleanup();

    // Switch — the first of WS-50's two wordings: this window is minimized.
    const switched = show("code-notes.md - Code");
    await waitFor(() => expect(screen.queryAllByRole("option").length).toBeGreaterThan(0));
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    fireEvent.keyDown(input(), { key: "Enter" });
    await waitFor(() =>
      expect(capture(switched.container, "").said).toBe(
        "Restored and switched to code-notes.md.",
      ),
    );
    lines.push(capture(switched.container, "Enter on a minimized window"));
    cleanup();

    // The other half of WS-50's switch pair, which is the ordinary one: a
    // window already on screen, announced as its app and then its title.
    const raised = show("spec.md", {
      // The full path, so the row resolves to the installed app's own name
      // rather than to the executable's base name.
      windows: [
        windowFixture({
          hwnd: 22,
          title: "spec.md - Visual Studio Code",
          exe: "C:\\Program Files\\Code\\code.exe",
        }),
      ],
    });
    await waitFor(() => expect(screen.queryAllByRole("option").length).toBeGreaterThan(0));
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    fireEvent.keyDown(input(), { key: "Enter" });
    await waitFor(() =>
      expect(capture(raised.container, "").said).toBe("Switched to Visual Studio Code, spec.md."),
    );
    lines.push(capture(raised.container, "Enter on a window already on screen"));
    cleanup();

    // Mode change — KB-14, which is the same region.
    const mode = show("//");
    await waitFor(() =>
      expect(capture(mode.container, "").field).toBe("Search clipboard history"),
    );
    lines.push(capture(mode.container, "Enters clipboard history"));

    expect(lines.map((line) => line.said)).toEqual([
      "Copied.",
      "Restored and switched to code-notes.md.",
      "Switched to Visual Studio Code, spec.md.",
      "Clipboard history. 0 items.",
    ]);

    agreesWithTheCheckedInDocument(
      "transcript-kb15.md",
      transcriptMarkdown(
        "Screen-reader transcript — KB-15",
        [
          "Generated by `src/components/SearchBar.transcript.test.tsx`: one line per",
          "outcome class that completes without closing the overlay. Failures are not",
          "here — they go to the assertive `role=\"alert\"` strip (`lib/notify.tsx`),",
          "which is a different region on purpose.",
          "",
          '`"Pasted into <app>."` is announced on the clipboard paste path, which',
          "hides the overlay as it fires (CL-18); its wording is asserted in",
          "`SearchBar.clipboard.test.tsx` rather than recorded here, because a line",
          "of transcript for a window that is going away would read as if the user",
          "were still looking at it.",
        ].join("\n"),
        lines,
      ),
    );
  });
});
