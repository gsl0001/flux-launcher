// @vitest-environment jsdom
//
// Quick Look's keyboard, through the real search bar: KB-9's two branches, the
// open/close transitions of QL-2, KB-10's Esc layering, and the preview
// following the selection (QL-2, QL-3).
//
// A separate file from `SearchBar.test.tsx` on purpose — that one is about
// slash mode and the settle, and these are about a different feature's binding.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import SearchBar from "./SearchBar";
import { MotionProvider } from "../lib/MotionProvider";
import type { AppEntry, CustomCommand, RecentFile, Usage } from "../lib/commands";
import type { PreviewTarget } from "../lib/preview";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));
vi.mock("../lib/hide", () => ({
  default: () => {},
  hideAndSettle: async () => {},
  HIDE_SETTLED_EVENT: "flux:hide-settled",
}));
vi.mock("../lib/notify", () => ({ useNotify: () => () => {} }));
vi.mock("../lib/RefreshProvider", () => ({ useRefresh: () => 0 }));

/** Stable identities: `SearchBar` rebuilds its source registry when the tools
 *  it is handed change, and an inline arrow prop would do that on every render
 *  — restarting the search, and with it the selection, under the test. */
const noop = () => {};
const noCommands: CustomCommand[] = [];
const noUsage: Usage = {};

const apps: AppEntry[] = [];
const recents: RecentFile[] = [
  {
    name: "report.pdf",
    path: "C:\\Users\\me\\Documents\\report.pdf",
    icon: null,
    last_used_ms: 2,
    kind: "file",
  },
  {
    name: "report-old.pdf",
    path: "C:\\Users\\me\\Documents\\report-old.pdf",
    icon: null,
    last_used_ms: 1,
    kind: "file",
  },
];

/** The bar with the query and the preview target held above it, as Overlay
 *  holds them — the keys under test all read one and write the other. */
function Harness({
  initialQuery,
  always = false,
  onScroll,
}: {
  initialQuery: string;
  always?: boolean;
  onScroll?: (cmd: string) => void;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [target, setTarget] = useState<PreviewTarget | null>(null);
  return (
    <MotionProvider name="instant">
      <SearchBar
        apps={apps}
        commands={noCommands}
        recents={recents}
        usage={noUsage}
        indexing={false}
        query={query}
        onQueryChange={setQuery}
        addMode={false}
        onPin={noop}
        onOpenSettings={noop}
        inputRef={createRef<HTMLInputElement>()}
        previewOpen={target !== null}
        onPreviewChange={setTarget}
        onPreviewScroll={onScroll}
        quicklookSpaceAlways={always}
      />
      {/* Stands in for the panel Overlay mounts, so a test can see what the bar
          pointed it at without rendering the whole preview. */}
      <div data-testid="preview">{target ? target.path : "closed"}</div>
    </MotionProvider>
  );
}

const input = () => screen.getByRole("combobox");
const previewed = () => screen.getByTestId("preview").textContent;

/** Types a Space the way a browser does: the handler runs, and if it did not
 *  call `preventDefault` the character lands in the field. */
function pressSpace(caret?: number) {
  const field = input() as HTMLInputElement;
  // The caret is at the end of what has been typed unless a test says
  // otherwise — jsdom does not move it for a programmatically set value, and
  // KB-9 reads it.
  field.setSelectionRange(caret ?? field.value.length, caret ?? field.value.length);
  const notPrevented = fireEvent.keyDown(field, { key: " ", code: "Space" });
  if (notPrevented) {
    fireEvent.change(field, { target: { value: `${field.value} ` } });
  }
}

/** Waits for the dropdown to hold rows: the pool is asynchronous, and Space
 *  cannot preview a row that is not there yet. */
async function rows() {
  return screen.findAllByRole("option");
}

afterEach(cleanup);

describe("KB-9 through the search bar", () => {
  /** 05's own acceptance case: `visual studio` then Space types a space; the
   *  second Space previews. */
  it("types a space mid-query, and previews on the second press", async () => {
    render(<Harness initialQuery="report" />);
    await rows();

    pressSpace();
    expect((input() as HTMLInputElement).value).toBe("report ");
    expect(previewed()).toBe("closed");

    await rows();
    pressSpace();
    expect(previewed()).toBe("C:\\Users\\me\\Documents\\report.pdf");
  });

  /** The other acceptance case: the query is exactly the top row's name. */
  it("previews on the first press when the query is the row's name", async () => {
    render(<Harness initialQuery="report.pdf" />);
    await rows();
    pressSpace();
    expect(previewed()).toBe("C:\\Users\\me\\Documents\\report.pdf");
  });

  /** KB-9's empty-query case reaches the rule and stops at the row: with no
   *  query the dropdown is closed, so there is nothing highlighted to preview
   *  and Space types a space like any other key. */
  it("types a space on an empty query, where there is no row to preview", async () => {
    render(<Harness initialQuery="" />);
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    pressSpace();
    expect(previewed()).toBe("closed");
    expect((input() as HTMLInputElement).value).toBe(" ");
  });

  /** QL-1's `quicklook_space_always` flips the first case. */
  it("previews mid-query under quicklook_space_always", async () => {
    render(<Harness initialQuery="report" always />);
    await rows();
    pressSpace();
    expect(previewed()).toBe("C:\\Users\\me\\Documents\\report.pdf");
    expect((input() as HTMLInputElement).value).toBe("report");
  });

  /** The hint appears only while the binding is live, so nobody is guessing. */
  it("shows the ␣ preview hint only when Space would preview", async () => {
    const view = render(<Harness initialQuery="report" />);
    await rows();
    expect(view.container.querySelector("[data-flux-space-hint]")).toBeNull();
    cleanup();

    const live = render(<Harness initialQuery="report.pdf" />);
    await rows();
    expect(live.container.querySelector("[data-flux-space-hint]")).toBeTruthy();
  });
});

describe("QL-2 and KB-10 — the transitions", () => {
  it("closes on a second Space", async () => {
    render(<Harness initialQuery="report.pdf" />);
    await rows();
    pressSpace();
    expect(previewed()).not.toBe("closed");
    pressSpace();
    expect(previewed()).toBe("closed");
  });

  /** KB-10: the first Esc peels the preview and nothing else — the query is
   *  still there, and the overlay is not touched. */
  it("Esc closes the preview before it clears the query", async () => {
    render(<Harness initialQuery="report.pdf" />);
    await rows();
    pressSpace();
    expect(previewed()).not.toBe("closed");

    fireEvent.keyDown(input(), { key: "Escape" });
    expect(previewed()).toBe("closed");
    expect((input() as HTMLInputElement).value).toBe("report.pdf");

    // The second press is the layer below: clear the query.
    fireEvent.keyDown(input(), { key: "Escape" });
    expect((input() as HTMLInputElement).value).toBe("");
  });

  /** QL-2: typing any character closes the preview and returns to the query. */
  it("typing closes the preview", async () => {
    render(<Harness initialQuery="report.pdf" />);
    await rows();
    pressSpace();
    expect(previewed()).not.toBe("closed");
    fireEvent.change(input(), { target: { value: "report.pdfx" } });
    expect(previewed()).toBe("closed");
  });

  /** KB-7: `Ctrl+↑/↓` and `Ctrl+Home/End` scroll the panel, and only while it
   *  is open — the list keeps those keys otherwise. */
  it("routes Ctrl+arrows to the panel only while it is open", async () => {
    const seen: string[] = [];
    render(<Harness initialQuery="report.pdf" onScroll={(cmd) => seen.push(cmd)} />);
    await rows();

    fireEvent.keyDown(input(), { key: "ArrowDown", ctrlKey: true });
    expect(seen).toEqual([]);

    pressSpace();
    fireEvent.keyDown(input(), { key: "ArrowDown", ctrlKey: true });
    fireEvent.keyDown(input(), { key: "End", ctrlKey: true });
    expect(seen).toEqual(["down", "end"]);
  });
});

describe("QL-2 — the preview follows the selection", () => {
  it("repoints at the newly highlighted row, debounced", async () => {
    render(<Harness initialQuery="report" always />);
    await rows();
    pressSpace();
    expect(previewed()).toBe("C:\\Users\\me\\Documents\\report.pdf");

    fireEvent.keyDown(input(), { key: "ArrowDown" });
    // Not yet: the panel is repointed once the selection settles, so holding an
    // arrow key does not start a read per row (QL-3).
    expect(previewed()).toBe("C:\\Users\\me\\Documents\\report.pdf");

    await waitFor(() => expect(previewed()).toBe("C:\\Users\\me\\Documents\\report-old.pdf"));
  });
});

describe("QL-1's mouse affordance", () => {
  /** Space is the keyboard's way in and invisible to a pointer, so every
   *  previewable row carries an eye glyph that opens the panel for that row. */
  it("gives every previewable row an eye labelled for the file", async () => {
    render(<Harness initialQuery="report" />);
    await rows();
    const eyes = screen.getAllByLabelText(/^Preview /);
    expect(eyes.length).toBeGreaterThan(0);
    expect(eyes[0].getAttribute("aria-label")).toBe("Preview report.pdf");
    // Out of the tab order: focus stays in the search field (QL-14, PS-15).
    expect(eyes[0].getAttribute("tabindex")).toBe("-1");
  });

  /** And *stays* on it. The panel follows the selection on a 60 ms debounce
   *  (QL-2), so a click that opened the panel without moving the highlight used
   *  to be undone a moment later — the assertion has to run past that window or
   *  the snap-back passes unnoticed. */
  it("opens the panel for the row it sits on", async () => {
    render(<Harness initialQuery="report" />);
    await rows();
    expect(previewed()).toBe("closed");

    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByLabelText("Preview report-old.pdf"));
      expect(previewed()).toBe("C:\\Users\\me\\Documents\\report-old.pdf");
      // Well past FOLLOW_MS, so the follow has had its say: it agrees with the
      // click rather than overruling it.
      await act(async () => {
        vi.advanceTimersByTime(100);
      });
      expect(previewed()).toBe("C:\\Users\\me\\Documents\\report-old.pdf");
    } finally {
      vi.useRealTimers();
    }
  });

  /** Hidden until the row is hovered or something inside it takes focus — the
   *  glyph is an affordance, not a permanent column of icons. */
  it("is invisible until the row is hovered or focused", async () => {
    render(<Harness initialQuery="report" />);
    await rows();
    const eye = screen.getByLabelText("Preview report.pdf");
    expect(eye.className).toContain("opacity-0");
    expect(eye.className).toContain("group-hover:opacity-100");
    expect(eye.className).toContain("group-focus-within:opacity-100");
  });
});
