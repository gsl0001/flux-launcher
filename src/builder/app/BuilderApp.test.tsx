// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CSS_MESSAGE } from "../bridge";
import { DEFAULT_STATE } from "../state";
import { composeFile } from "../themeFile";
import { BuilderApp } from "./BuilderApp";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("BuilderApp", () => {
  it("has both previews, titled", () => {
    render(<BuilderApp />);
    expect(screen.getByTitle("Launcher preview").getAttribute("src")).toContain("preview.html?builder=1");
    expect(screen.getByTitle("Widget cards preview").getAttribute("src")).toBe("cards.html");
  });

  it("reloads the launcher frame for another layout and tab", () => {
    render(<BuilderApp />);
    fireEvent.click(screen.getByRole("radio", { name: "Sheet" }));
    expect(screen.getByTitle("Launcher preview").getAttribute("src")).toContain("layout=sheet");
    fireEvent.click(screen.getByRole("radio", { name: "Workbench" }));
    fireEvent.click(screen.getByRole("radio", { name: "All apps" }));
    expect(screen.getByTitle("Launcher preview").getAttribute("src")).toContain("tab=apps");
  });

  it("offers the tabs only for the Workbench layout", () => {
    render(<BuilderApp />);
    expect(screen.queryByRole("radio", { name: "All apps" })).not.toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Sheet" }));
    expect(screen.queryByRole("radio", { name: "All apps" })).toBeNull();
  });

  it("sends the file to a frame when it loads and again after an edit", () => {
    vi.useFakeTimers();
    render(<BuilderApp />);
    const frame = screen.getByTitle("Widget cards preview") as HTMLIFrameElement;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    fireEvent.load(frame);
    expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ type: CSS_MESSAGE }), location.origin);
    fireEvent.change(screen.getByLabelText("Your CSS"), { target: { value: ".x{color:red}" } });
    act(() => {
      vi.advanceTimersByTime(250);
    });
    const last = post.mock.calls[post.mock.calls.length - 1];
    expect((last[0] as { text: string }).text).toContain(".x{color:red}");
  });

  it("shows the generated section read-only and says when Flux accepts the file", () => {
    render(<BuilderApp />);
    expect(screen.getByLabelText("Generated").textContent).toContain("@layer flux-builder");
    expect(screen.getByRole("status").textContent).toMatch(/will accept/);
  });

  it("says when Flux would refuse the file", () => {
    render(<BuilderApp />);
    fireEvent.change(screen.getByLabelText("Your CSS"), {
      target: { value: ".x{background:url(https://a.test/b.png)}" },
    });
    expect(screen.getByRole("status").textContent).not.toMatch(/will accept/);
  });

  it("keeps the latest board message from its own frame only", () => {
    render(<BuilderApp />);
    const frame = screen.getByTitle("Widget cards preview") as HTMLIFrameElement;
    const board = { type: "flux-builder:board", height: 1234, sizes: {}, tokens: {} };
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: board, origin: location.origin, source: window }));
    });
    expect(frame.style.height).not.toBe("1234px");
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", { data: board, origin: location.origin, source: frame.contentWindow }),
      );
    });
    expect(frame.style.height).toBe("1234px");
  });

  it("opens a theme file, restoring the controls and the custom CSS", async () => {
    render(<BuilderApp />);
    const text = composeFile({ ...DEFAULT_STATE, name: "Ember", base: "carbon" }, ".k{color:red}");
    fireEvent.change(screen.getByLabelText("Open a theme file…"), { target: { files: [new File([text], "ember.css")] } });
    await waitFor(() => expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Ember"));
    expect((screen.getByLabelText("Base theme") as HTMLSelectElement).value).toBe("carbon");
    expect((screen.getByLabelText("Your CSS") as HTMLTextAreaElement).value).toBe(".k{color:red}");
  });

  it("still opens a file Flux would refuse, so it can be fixed", async () => {
    render(<BuilderApp />);
    const text = composeFile(DEFAULT_STATE, ".k{background:url(https://a.test/b.png)}");
    fireEvent.change(screen.getByLabelText("Open a theme file…"), { target: { files: [new File([text], "bad.css")] } });
    await waitFor(() => expect((screen.getByLabelText("Your CSS") as HTMLTextAreaElement).value).toContain("url("));
    expect(screen.getByRole("status").textContent).toMatch(/refuse/);
  });

  describe("download", () => {
    it("shows the reason and saves nothing for a file Flux would refuse", () => {
      const create = vi.fn(() => "blob:x");
      Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() });
      render(<BuilderApp />);
      fireEvent.change(screen.getByLabelText("Your CSS"), {
        target: { value: ".x{background:url(https://a.test/b.png)}" },
      });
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
