// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CSS_MESSAGE } from "../bridge";
import { HIGHLIGHT_MESSAGE, MODE_MESSAGE, PARTS_MESSAGE, SELECT_MESSAGE } from "../selectMessages";
import type { Painted } from "../shared";
import { DEFAULT_STATE } from "../state";
import { composeFile } from "../themeFile";
import { BuilderApp } from "./BuilderApp";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const PAINTED: Painted = {
  color: "rgb(16, 32, 48)", background: "rgba(0, 0, 0, 0)", border: "rgb(0, 0, 0)", backdrop: "rgb(250, 250, 250)", behind: "rgb(250, 250, 250)",
  font: "Inter Variable", size: 16, weight: 600, radius: 0, opacity: 1,
};
const frame = (title: string) => screen.getByTitle(title) as HTMLIFrameElement;
const fromFrame = (title: string, data: unknown) =>
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, origin: location.origin, source: frame(title).contentWindow }));
  });
const cssTab = () => fireEvent.click(screen.getByRole("tab", { name: "CSS" }));

describe("BuilderApp", () => {
  it("has the parts list, the preview and the inspector", () => {
    render(<BuilderApp />);
    expect(screen.getByRole("navigation", { name: "Parts list" })).toBeTruthy();
    expect(screen.getByRole("tree", { name: "Parts" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Preview" })).toBeTruthy();
    expect(screen.getByRole("complementary", { name: "Inspector" })).toBeTruthy();
  });

  it("has both previews, titled, and shows one at a time", () => {
    render(<BuilderApp />);
    expect(frame("Launcher preview").getAttribute("src")).toContain("preview.html?builder=1");
    expect(frame("Widget cards preview").getAttribute("src")).toBe("cards.html");
    expect(frame("Widget cards preview").classList.contains("fb-frame-off")).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "Widgets" }));
    expect(frame("Widget cards preview").classList.contains("fb-frame-off")).toBe(false);
    expect(frame("Launcher preview").classList.contains("fb-frame-off")).toBe(true);
    expect(screen.queryByRole("radio", { name: "Sheet" })).toBeNull();
  });

  it("reloads the launcher frame for another layout and tab", () => {
    render(<BuilderApp />);
    fireEvent.click(screen.getByRole("radio", { name: "Sheet" }));
    expect(frame("Launcher preview").getAttribute("src")).toContain("layout=sheet");
    fireEvent.click(screen.getByRole("radio", { name: "Workbench" }));
    fireEvent.click(screen.getByRole("radio", { name: "All apps" }));
    expect(frame("Launcher preview").getAttribute("src")).toContain("tab=apps");
  });

  it("offers the tabs only for the Workbench layout", () => {
    render(<BuilderApp />);
    expect(screen.queryByRole("radio", { name: "All apps" })).not.toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Sheet" }));
    expect(screen.queryByRole("radio", { name: "All apps" })).toBeNull();
  });

  it("tells both frames the pointer mode", () => {
    render(<BuilderApp />);
    const post = vi.spyOn(frame("Widget cards preview").contentWindow!, "postMessage");
    fireEvent.click(screen.getByRole("radio", { name: "Interact" }));
    expect(post).toHaveBeenCalledWith({ type: MODE_MESSAGE, mode: "interact" }, location.origin);
  });

  it("sends the file to a frame when it loads and again after an edit", () => {
    vi.useFakeTimers();
    render(<BuilderApp />);
    const post = vi.spyOn(frame("Widget cards preview").contentWindow!, "postMessage");
    fireEvent.load(frame("Widget cards preview"));
    expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ type: CSS_MESSAGE }), location.origin);
    cssTab();
    fireEvent.change(screen.getByLabelText("Your CSS"), { target: { value: ".x{color:red}" } });
    act(() => {
      vi.advanceTimersByTime(250);
    });
    const sent = post.mock.calls.map((c) => c[0] as { type: string; text?: string }).filter((m) => m.type === CSS_MESSAGE);
    expect(sent[sent.length - 1].text).toContain(".x{color:red}");
  });

  it("shows the generated section read-only and says when Flux accepts the file", () => {
    render(<BuilderApp />);
    cssTab();
    expect(screen.getByLabelText("Generated").textContent).toContain("@layer flux-builder");
    expect(screen.getByRole("status").textContent).toMatch(/will accept/);
  });

  it("says when Flux would refuse the file", () => {
    render(<BuilderApp />);
    cssTab();
    fireEvent.change(screen.getByLabelText("Your CSS"), { target: { value: ".x{background:url(https://a.test/b.png)}" } });
    expect(screen.getByRole("status").textContent).not.toMatch(/will accept/);
  });

  it("keeps the latest board message from its own frame only", () => {
    render(<BuilderApp />);
    const board = { type: "flux-builder:board", height: 1234, sizes: {}, tokens: {} };
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: board, origin: location.origin, source: window }));
    });
    expect(frame("Widget cards preview").style.height).not.toBe("1234px");
    fromFrame("Widget cards preview", board);
    expect(frame("Widget cards preview").style.height).toBe("1234px");
  });

  it("shows a part picked in a frame, and goes back to the theme on Escape", () => {
    render(<BuilderApp />);
    fromFrame("Widget cards preview", { type: SELECT_MESSAGE, key: "clock/time", shared: [{ kind: "color", token: "--w-text" }], painted: PAINTED });
    expect(screen.getByRole("heading", { name: "Clock › time" })).toBeTruthy();
    expect(screen.getByLabelText("Text colour")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("heading", { name: "Clock › time" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Theme" })).toBeTruthy();
  });

  it("lists the parts the frames render, and picks one from the list in its own view", () => {
    render(<BuilderApp />);
    const post = vi.spyOn(frame("Widget cards preview").contentWindow!, "postMessage");
    fromFrame("Widget cards preview", { type: PARTS_MESSAGE, keys: ["clock/card", "clock/time"] });
    fireEvent.click(screen.getByText("Clock"));
    fireEvent.click(screen.getByText("time"));
    expect(post).toHaveBeenCalledWith({ type: HIGHLIGHT_MESSAGE, key: "clock/time", select: true }, location.origin);
    expect(frame("Widget cards preview").classList.contains("fb-frame-off")).toBe(false);
  });

  it("undoes and redoes from the toolbar", () => {
    render(<BuilderApp />);
    const undo = screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement;
    expect(undo.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Ember" } });
    fireEvent.click(undo);
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("My theme");
    fireEvent.click(screen.getByRole("button", { name: "Redo" }));
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Ember");
  });

  it("opens and closes the parts drawer", () => {
    render(<BuilderApp />);
    const toggle = screen.getByRole("button", { name: "Parts" });
    expect(toggle.getAttribute("aria-controls")).toBe("fb-parts");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("opens a theme file, restoring the controls and the custom CSS, with a fresh history", async () => {
    render(<BuilderApp />);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Draft" } });
    const text = composeFile({ ...DEFAULT_STATE, name: "Ember", base: "carbon" }, ".k{color:red}");
    fireEvent.change(screen.getByLabelText("Open a theme file…"), { target: { files: [new File([text], "ember.css")] } });
    await waitFor(() => expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Ember"));
    expect((screen.getByLabelText("Base theme") as HTMLSelectElement).value).toBe("carbon");
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true);
    cssTab();
    expect((screen.getByLabelText("Your CSS") as HTMLTextAreaElement).value).toBe(".k{color:red}");
  });

  it("still opens a file Flux would refuse, so it can be fixed", async () => {
    render(<BuilderApp />);
    const text = composeFile(DEFAULT_STATE, ".k{background:url(https://a.test/b.png)}");
    fireEvent.change(screen.getByLabelText("Open a theme file…"), { target: { files: [new File([text], "bad.css")] } });
    cssTab();
    await waitFor(() => expect((screen.getByLabelText("Your CSS") as HTMLTextAreaElement).value).toContain("url("));
    expect(screen.getByRole("status").textContent).toMatch(/refuse/);
  });

  describe("download", () => {
    it("shows the reason and saves nothing for a file Flux would refuse", () => {
      const create = vi.fn(() => "blob:x");
      Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() });
      render(<BuilderApp />);
      cssTab();
      fireEvent.change(screen.getByLabelText("Your CSS"), { target: { value: ".x{background:url(https://a.test/b.png)}" } });
      fireEvent.click(screen.getByRole("button", { name: "Download" }));
      expect(screen.getByRole("alert").textContent).toMatch(/outside the file/);
      expect(create).not.toHaveBeenCalled();
    });

    it("saves an accepted file and says where to import it", () => {
      const create = vi.fn(() => "blob:x");
      Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() });
      const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
      render(<BuilderApp />);
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Warm Ember" } });
      fireEvent.click(screen.getByRole("button", { name: "Download" }));
      expect(create).toHaveBeenCalledTimes(1);
      expect(click).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByText(/Saved warm-ember\.css/).textContent).toMatch(/Settings → Appearance → Import theme/);
      expect(screen.getByRole("link", { name: /theme docs/i }).getAttribute("href")).toMatch(/widget-themes\.md$/);
      click.mockRestore();
    });
  });
});
