// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import Commands from "./Commands";
import type { FluxConfig } from "../../lib/commands";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));

afterEach(cleanup);

const config = { commands: [] } as unknown as FluxConfig;

describe("the new-command form", () => {
  it("previews what the command will do as you type", () => {
    render(<Commands config={config} update={vi.fn(async () => true)} />);

    fireEvent.change(screen.getByPlaceholderText("gh"), { target: { value: "gh" } });
    fireEvent.change(screen.getByPlaceholderText("https://github.com/search?q={query}"), {
      target: { value: "https://github.com/search?q={query}" },
    });

    expect(
      screen.getByText("Type /gh your words → opens https://github.com/search?q=your%20words"),
    ).toBeTruthy();
  });

  it("tips about {query} when the target cannot take arguments", () => {
    render(<Commands config={config} update={vi.fn(async () => true)} />);

    fireEvent.change(screen.getByPlaceholderText("https://github.com/search?q={query}"), {
      target: { value: "https://example.com" },
    });

    expect(screen.getByText(/without it the command takes no arguments/)).toBeTruthy();
  });
});
