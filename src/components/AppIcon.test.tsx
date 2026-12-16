// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AppIcon } from "./AppIcon";
import { SETTING_GLYPHS } from "../lib/kinds";

// Outside a Tauri window the real one throws; the row must fall through to a
// drawn glyph either way, and this makes the failure mode visible if it does not.
vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => `http://asset.localhost/${path}`,
}));

afterEach(cleanup);

describe("AppIcon", () => {
  it("draws every settings category glyph rather than requesting it as an image", () => {
    for (const glyph of SETTING_GLYPHS) {
      const { container, unmount } = render(
        <AppIcon name="Power Options" icon={null} glyph={glyph} />,
      );

      const svg = container.querySelector("svg");
      expect(svg, glyph).not.toBeNull();
      expect(svg?.querySelectorAll("path").length, glyph).toBeGreaterThan(0);
      // The bug this replaces: `icon: "controlpanel"` became an
      // `http://asset.localhost/controlpanel` request that the asset scope
      // blocks, and the row fell back to a letter avatar.
      expect(container.querySelector("img"), glyph).toBeNull();

      unmount();
    }
  });

  it("requests a cached file and never a symbolic name", () => {
    // Quick actions carry names like these in `icon`; each one used to become
    // an asset-protocol request that was refused and logged.
    for (const name of ["speaker", "microphone", "battery", "toggle"]) {
      const { container, unmount } = render(<AppIcon name="Speakers" icon={name} />);
      expect(container.querySelector("img"), name).toBeNull();
      unmount();
    }
    for (const path of ["C:\\Users\\me\\AppData\\Local\\Flux\\icons\\a.png", "\\\\host\\share\\a.png"]) {
      const { container, unmount } = render(<AppIcon name="App" icon={path} />);
      expect(container.querySelector("img"), path).not.toBeNull();
      unmount();
    }
  });

  it("still draws the folder and command glyphs it drew before", () => {
    for (const glyph of ["folder", "command"] as const) {
      const { container, unmount } = render(<AppIcon name="x" icon={null} glyph={glyph} />);
      expect(container.querySelector("svg"), glyph).not.toBeNull();
      unmount();
    }
  });

  it("prefers a real icon over a glyph, and a letter avatar over nothing", () => {
    const withIcon = render(
      <AppIcon name="Chrome" icon="data:image/png;base64,AAAA" glyph="system" />,
    );
    expect(withIcon.container.querySelector("img")).not.toBeNull();
    withIcon.unmount();

    const bare = render(<AppIcon name="Chrome" icon={null} />);
    expect(bare.container.querySelector("svg")).toBeNull();
    expect(bare.container.textContent).toBe("C");
  });

  it("names its launcher part only where it is asked to", () => {
    const launcher = render(<AppIcon name="Chrome" icon={null} />);
    expect(launcher.container.querySelector('[data-lpart~="monogram"]')).not.toBeNull();
    launcher.unmount();

    const widget = render(<AppIcon name="Chrome" icon={null} lpart="result-icon" parts={false} />);
    expect(widget.container.querySelector("[data-lpart]")).toBeNull();
  });
});
