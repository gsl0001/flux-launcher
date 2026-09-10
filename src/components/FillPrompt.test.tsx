// @vitest-environment jsdom
//
// SN-9's named-fill prompt: that it renders the question, and that answering it
// is what drives `runWithFills` to its second call. The loop is the point —
// a prompt that renders but never resolves would hang a snippet run forever.

import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FillPrompt, useFillPrompt, type PendingFill } from "./FillPrompt";
import { snippetSource } from "../lib/sources/snippets";
import type { ExpandOutcome, Snippet } from "../lib/commands";

afterEach(cleanup);

const snippet: Snippet = {
  id: "sn-1",
  trigger: ";hi",
  name: "Greeting",
  body: "Hello {name}, from {city}.",
  case_sensitive: false,
  word_boundary: true,
  enabled: true,
  created_ms: 0,
  last_used_ms: 0,
  use_count: 0,
};

const pending = (name: string, resolve = vi.fn()): PendingFill => ({
  name,
  snippet,
  resolve,
});

describe("the field", () => {
  it("names the placeholder it is asking about", () => {
    render(<FillPrompt pending={pending("name")} onSubmit={vi.fn()} onCancel={vi.fn()} />);

    expect(screen.getByTestId("fill-prompt")).toBeTruthy();
    expect(screen.getByLabelText("name for Greeting")).toBeTruthy();
  });

  it("renders nothing at all when there is no question", () => {
    render(<FillPrompt pending={null} onSubmit={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.queryByTestId("fill-prompt")).toBeNull();
  });

  it("submits on Enter and cancels on Escape", () => {
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    render(<FillPrompt pending={pending("name")} onSubmit={onSubmit} onCancel={onCancel} />);

    const field = screen.getByLabelText("name for Greeting");
    fireEvent.change(field, { target: { value: "Ada" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith("Ada");

    fireEvent.keyDown(field, { key: "Escape" });
    expect(onCancel).toHaveBeenCalled();
  });
});

describe("the prompt drives the fill loop (SN-9)", () => {
  /**
   * The backend's half: it says what it has not been given, in order.
   *
   * The loop asks `needsFill` rather than `expand` — the question is put to a
   * person looking at the overlay, so it has to be answered before FR-2's hide.
   */
  const backend = (seen: Array<Record<string, string>>) =>
    async (_id: string, fills: Record<string, string>): Promise<string[]> => {
      seen.push({ ...fills });
      return ["name", "city"].filter((n) => !(n in fills));
    };

  /** The rest of FR-2's order, which these two tests do not vary. */
  const plumbing = {
    priorWindow: async () => 0x1234,
    hide: async () => {},
    expand: async (): Promise<ExpandOutcome> => ({ outcome: "expanded", chars: 20 }),
  };

  it("answers each question in turn and expands once nothing is missing", async () => {
    const seen: Array<Record<string, string>> = [];
    const { result } = renderHook(() => useFillPrompt());

    const source = snippetSource([snippet], {
      ...plumbing,
      needsFill: backend(seen),
      promptFill: (name, s) => result.current.promptFill(name, s),
    });
    const row = source.toResult(snippet);

    let done = false;
    void row.primary().then(() => {
      done = true;
    });

    // First question: `{name}`, because it appears first in the body.
    await act(async () => {});
    expect(result.current.pending?.name).toBe("name");
    await act(async () => result.current.submit("Ada"));

    // Second: `{city}` — and the backend was called again with the first answer.
    expect(result.current.pending?.name).toBe("city");
    await act(async () => result.current.submit("London"));
    await act(async () => {});

    expect(done).toBe(true);
    expect(seen).toEqual([{}, { name: "Ada" }, { name: "Ada", city: "London" }]);
    expect(result.current.pending).toBeNull();
  });

  it("cancelling ends the run without expanding", async () => {
    const seen: Array<Record<string, string>> = [];
    const { result } = renderHook(() => useFillPrompt());

    const source = snippetSource([snippet], {
      ...plumbing,
      needsFill: backend(seen),
      promptFill: (name, s) => result.current.promptFill(name, s),
    });

    let rejected: unknown = null;
    let done = false;
    void source
      .toResult(snippet)
      .primary()
      .then(
        () => {
          done = true;
        },
        (e) => {
          rejected = e;
        },
      );

    await act(async () => {});
    await act(async () => result.current.cancel());
    await act(async () => {});

    // SN-9: cancelling is the user changing their mind, not a failure — the
    // promise resolves, and the backend was never asked a second time.
    expect(rejected).toBeNull();
    expect(done).toBe(true);
    expect(seen).toEqual([{}]);
  });
});

describe("every question is answered exactly once", () => {
  it("resolves an outstanding question with null when the overlay unmounts", async () => {
    const { result, unmount } = renderHook(() => useFillPrompt());

    let answer: string | null | undefined;
    await act(async () => {
      void result.current.promptFill("name", snippet).then((v) => {
        answer = v;
      });
    });
    expect(result.current.pending?.name).toBe("name");

    // The overlay goes away with the question still on screen. Without the
    // cleanup, `runWithFills` would `await` this promise forever, behind a
    // field that is no longer anywhere the user can reach.
    unmount();
    await act(async () => {});
    expect(answer).toBeNull();
  });

  it("cancels the first question when a second supersedes it", async () => {
    const { result } = renderHook(() => useFillPrompt());

    const answers: Array<string | null> = [];
    await act(async () => {
      void result.current.promptFill("name", snippet).then((v) => answers.push(v));
    });
    await act(async () => {
      void result.current.promptFill("city", snippet).then((v) => answers.push(v));
    });

    // The abandoned question resolved with null; only the newest is on screen.
    expect(answers).toEqual([null]);
    expect(result.current.pending?.name).toBe("city");

    await act(async () => result.current.submit("London"));
    expect(answers).toEqual([null, "London"]);
    expect(result.current.pending).toBeNull();
  });
});
