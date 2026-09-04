// @vitest-environment jsdom
//
// PR-9's other half. 0.2 ships no updater, so the requirement's "says how to
// check for updates manually" is met by a sentence in the product rather than
// by a setting, and a sentence in the product is the half a release note cannot
// stand in for. So it is tested where the user reads it.

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { About } from "./About";

vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.2.0" }));
vi.mock("@tauri-apps/api/path", () => ({
  appDataDir: async () => "C:\\Users\\me\\AppData\\Roaming\\flux\\",
  join: async (...parts: string[]) => parts.join(""),
}));

afterEach(cleanup);

describe("PR-9: no updater, said out loud", () => {
  it("tells the reader there are no update checks and how to look manually", () => {
    render(<About update={async () => true} />);
    expect(
      screen.getByText(
        "Flux 0.2 does not check for updates. To see whether a newer version exists, " +
          "open the project's releases page and compare it with the version above.",
      ),
    ).toBeTruthy();
  });

  it("puts the sentence in the About card, beneath the version it refers to", () => {
    render(<About update={async () => true} />);
    const card = screen.getByText("About Flux").closest("[data-flux-surface]");
    expect(card?.textContent).toContain("does not check for updates");
    expect(card?.textContent).toContain("Version");
  });
});
