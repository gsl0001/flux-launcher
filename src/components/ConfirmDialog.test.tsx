// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ConfirmDialog from "./ConfirmDialog";
import { MotionProvider } from "../lib/MotionProvider";

afterEach(cleanup);

/**
 * The shape every caller has: a button opens the dialog, and answering it
 * unmounts the dialog and leaves the button on screen.
 */
function Harness({ onCancel = () => {} }: { onCancel?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <MotionProvider name="instant">
      <button type="button" onClick={() => setOpen(true)}>
        Shut down
      </button>
      {open && (
        <ConfirmDialog
          message="Shut down this computer?"
          onConfirm={() => setOpen(false)}
          onCancel={() => {
            setOpen(false);
            onCancel();
          }}
        />
      )}
    </MotionProvider>
  );
}

describe("AX-6, focus return", () => {
  /** The dialog takes focus for itself, so it owes it back. */
  it("returns focus to the control that opened it when Esc closes it", () => {
    render(<Harness />);
    const opener = screen.getByRole("button", { name: "Shut down" });
    opener.focus();
    fireEvent.click(opener);

    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));

    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.activeElement).toBe(opener);
  });

  /** Same on the other answer, so neither path strands a keyboard user. */
  it("returns focus to the opener when the question is confirmed", () => {
    render(<Harness />);
    const opener = screen.getByRole("button", { name: "Shut down" });
    opener.focus();
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));

    expect(document.activeElement).toBe(opener);
  });

  /** An opener that left with the dialog is not focused back into a void. */
  it("does nothing when the opener is no longer in the document", () => {
    const onCancel = vi.fn();
    const { unmount } = render(<Harness onCancel={onCancel} />);
    const opener = screen.getByRole("button", { name: "Shut down" });
    opener.focus();
    fireEvent.click(opener);
    expect(() => unmount()).not.toThrow();
  });
});
