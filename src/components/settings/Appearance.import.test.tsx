// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Appearance from "./Appearance";
import type { FluxConfig, ImportedTheme } from "../../lib/commands";
import { THEME_REFUSAL_TEXT } from "../../lib/widgetTheme";

const importTheme = vi.hoisted(() => vi.fn<() => Promise<ImportedTheme>>());

vi.mock("../../lib/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/commands")>()),
  listWidgetThemes: async () => [
    {
      id: "user:glass",
      name: "Glass",
      hint: "Mine",
      base: "slate",
      css: "",
      format: 2,
      refused: null,
    },
  ],
  importTheme,
}));

vi.mock("../../lib/themeStatus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/themeStatus")>()),
  useThemeStatus: () => ({ safe_mode: false, disabled: null }),
}));

vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

const config = {
  schema: 2,
  accent: "amber",
  surface: "glass",
  motion: "subtle",
  opacity: 1,
  high_contrast: "auto",
  widget_theme: "slate",
  launcher_follows_widgets: false,
} as unknown as FluxConfig;

const TRUST = "A theme can change any text Flux shows, so import only themes you trust.";

describe("Appearance theme import", () => {
  const update = vi.fn(async () => true);

  beforeEach(() => {
    importTheme.mockReset();
    update.mockClear();
  });
  afterEach(cleanup);

  const renderPage = () => render(<Appearance config={config} update={update} />);
  const click = () => fireEvent.click(screen.getByRole("button", { name: "Import theme…" }));

  it("names a custom theme and its file, and leaves built-ins alone", async () => {
    renderPage();
    await screen.findByRole("button", { name: /Glass — Custom · glass\.css/ });
    const builtin = within(screen.getByRole("group", { name: "Widget theme" }))
      .getAllByRole("button", { name: /^Glass — / })
      .filter((b) => !/Custom/.test(b.getAttribute("aria-label") ?? ""));
    expect(builtin).toHaveLength(1);
  });

  it("says what was imported and does not write the config itself", async () => {
    importTheme.mockResolvedValue({
      status: "imported",
      id: "user:ember",
      name: "Ember",
      file: "ember.css",
    });
    renderPage();
    click();
    const note = await screen.findByText(/Imported Ember as ember\.css/);
    expect(note.textContent).toContain('"Launcher matches widget theme" is on');
    expect(note.textContent).toContain(TRUST);
    expect(update).not.toHaveBeenCalledWith(expect.objectContaining({ widget_theme: expect.anything() }));
  });

  it("says why a refused theme was not imported", async () => {
    importTheme.mockResolvedValue({ status: "refused", name: "Bad", reason: "url-not-image-data" });
    renderPage();
    click();
    expect((await screen.findByText(/Bad was not imported:/)).textContent).toBe(
      `Bad was not imported: ${THEME_REFUSAL_TEXT["url-not-image-data"]}`,
    );
  });

  it("says nothing when the picker is cancelled", async () => {
    importTheme.mockResolvedValue({ status: "cancelled" });
    renderPage();
    click();
    await waitFor(() => expect(importTheme).toHaveBeenCalled());
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "Import theme…" }) as HTMLButtonElement).disabled).toBe(false),
    );
    expect(screen.queryByText(/Imported|not imported|Import failed/)).toBeNull();
  });

  it("reports a failed dialog", async () => {
    importTheme.mockRejectedValue("the open dialog failed (0x80004005)");
    renderPage();
    click();
    expect(
      await screen.findByText("Import failed: the open dialog failed (0x80004005)"),
    ).toBeTruthy();
  });

  it("warns before any click", () => {
    renderPage();
    expect(screen.getByText(/A theme can change any text Flux shows/).textContent).toContain(TRUST);
  });
});
