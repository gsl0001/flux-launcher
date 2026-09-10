// @vitest-environment jsdom
//
// PR-9's other half. 0.2 ships no updater, so the requirement's "says how to
// check for updates manually" is met by a sentence in the product rather than
// by a setting, and a sentence in the product is the half a release note cannot
// stand in for. So it is tested where the user reads it.

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { About } from "./About";

/** What `getVersion` answers, so a test can change it. The sentence names the
 *  version it fetched, and a fixed mock could not tell that apart from the
 *  number being written into the sentence by hand. */
const app = vi.hoisted(() => ({ version: "0.2.0" }));

vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => app.version }));
vi.mock("@tauri-apps/api/path", () => ({
  appDataDir: async () => "C:\\Users\\me\\AppData\\Roaming\\flux\\",
  join: async (...parts: string[]) => parts.join(""),
}));

const sentence = (version: string) =>
  `${version} does not check for updates. To see whether a newer version exists, ` +
  "open the project's releases page and compare it with the version above.";

beforeEach(() => {
  app.version = "0.2.0";
});
afterEach(cleanup);

describe("PR-9: no updater, said out loud", () => {
  it("tells the reader there are no update checks and how to look manually", async () => {
    render(<About update={async () => true} />);
    expect(await screen.findByText(sentence("Flux 0.2.0"))).toBeTruthy();
  });

  it("names the version it fetched rather than one written into the sentence", async () => {
    app.version = "0.3.1";
    render(<About update={async () => true} />);
    expect(await screen.findByText(sentence("Flux 0.3.1"))).toBeTruthy();
  });

  it("says it without a number until the version arrives", () => {
    render(<About update={async () => true} />);
    expect(screen.getByText(sentence("Flux"))).toBeTruthy();
  });

  it("puts the sentence in the About card, beneath the version it refers to", () => {
    render(<About update={async () => true} />);
    const card = screen.getByText("About Flux").closest("[data-flux-surface]");
    expect(card?.textContent).toContain("does not check for updates");
    expect(card?.textContent).toContain("Version");
  });
});
