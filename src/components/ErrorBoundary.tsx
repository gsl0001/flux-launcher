import React from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";

import { clearPriorWindow } from "../lib/commands";

/** Where recent automatic reloads are remembered; survives the reload itself. */
const RELOADS_KEY = "flux:error-reloads";

/**
 * A root that keeps failing is a fault a reload does not clear. Counted over
 * a window rather than timed since the last one, because a launcher that
 * fails on every showing fails minutes apart and would otherwise flash away
 * forever without ever reaching the fallback.
 */
const RELOAD_WINDOW_MS = 10 * 60_000;
const RELOADS_PER_WINDOW = 2;

/** Rust's request to hide the overlay; matches `DISMISS_EVENT` in `lib.rs`. */
const DISMISS_EVENT = "flux:dismiss";

/** How long a reload waits for the hide before going ahead without it. */
const HIDE_WAIT_MS = 400;

type Props = {
  /** The launcher covers the screen, so it hides before anything else. */
  kind: "launcher" | "widget";
  children: React.ReactNode;
};

/** `card` is false while a reload is on its way, so the card does not flash. */
type State = { failed: boolean; card: boolean };

/** Whether this failure gets the one automatic reload, recording that it did. */
export function claimReload(now: number, storage: Pick<Storage, "getItem" | "setItem">): boolean {
  let recent: number[] = [];
  try {
    const stored: unknown = JSON.parse(storage.getItem(RELOADS_KEY) ?? "[]");
    if (Array.isArray(stored)) {
      recent = stored.filter((t): t is number => typeof t === "number" && now - t < RELOAD_WINDOW_MS);
    }
  } catch {
    // Unreadable history counts as none.
  }
  if (recent.length >= RELOADS_PER_WINDOW) return false;
  storage.setItem(RELOADS_KEY, JSON.stringify([...recent, now]));
  return true;
}

/**
 * Hides the launcher without `lib/hide`, whose announcement needs the tree
 * that has just failed. The paste target is still cleared, because every
 * showing ends with that (FR-1).
 */
const hideWindow = () => {
  void clearPriorWindow().catch((e) => console.error("flux: could not clear the paste target", e));
  return getCurrentWindow()
    .hide()
    .catch((e) => console.error("flux: could not hide after an error", e));
};

/**
 * The last line of defence for a root.
 *
 * Without it React unmounts the whole tree on a render error. For the launcher
 * that removes the Esc and blur handlers from a full-screen, always-on-top
 * window, which then cannot be dismissed; for a widget it leaves an empty
 * window until the next launch.
 *
 * So the launcher hides at once, and either root reloads itself once. A root
 * that fails again straight away shows a small card with the way out instead.
 */
export default class ErrorBoundary extends React.Component<Props, State> {
  state: State = { failed: false, card: false };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo) {
    console.error(`flux: the ${this.props.kind} failed to render`, error, info.componentStack);
    const hidden = this.props.kind === "launcher" ? hideWindow() : Promise.resolve();
    let reload = false;
    try {
      reload = claimReload(Date.now(), window.sessionStorage);
    } catch {
      // No storage means no loop guard, and a reload loop is worse than a card.
    }
    if (!reload) {
      this.setState({ card: true });
      return;
    }
    // The hide is an IPC a navigation can cancel, so the reload waits for it,
    // but not for long: a bridge that never answers must not block recovery.
    const waited = new Promise<void>((resolve) => setTimeout(resolve, HIDE_WAIT_MS));
    void Promise.race([hidden, waited]).then(() => window.location.reload());
  }

  private undismiss: (() => void) | undefined;
  private mounted = false;

  componentDidMount() {
    this.mounted = true;
    window.addEventListener("keydown", this.onKeyDown);
    if (this.props.kind !== "launcher") return;
    // Alt+F4 is refused by Rust and sent here as a request to hide. `App`
    // answers it while it is alive; this answers it while the fallback is up.
    listen(DISMISS_EVENT, () => {
      if (this.state.failed) void hideWindow();
    })
      .then((fn) => {
        if (this.mounted) this.undismiss = fn;
        else fn();
      })
      .catch((e) => console.error("flux: dismiss listener failed", e));
  }

  componentWillUnmount() {
    this.mounted = false;
    window.removeEventListener("keydown", this.onKeyDown);
    this.undismiss?.();
  }

  /** Esc still dismisses the launcher while the fallback is up. */
  onKeyDown = (e: KeyboardEvent) => {
    if (this.state.failed && this.props.kind === "launcher" && e.key === "Escape") {
      void hideWindow();
    }
  };

  render() {
    if (!this.state.failed) return this.props.children;
    if (!this.state.card) return null;

    const launcher = this.props.kind === "launcher";
    return (
      // The launcher's window covers the screen and takes every click, so the
      // area around the card is dimmed to show that, and a click on it hides
      // the window as a click outside the launcher normally would.
      <div
        role="alert"
        data-flux-error-fallback={this.props.kind}
        onClick={launcher ? () => void hideWindow() : undefined}
        style={{
          position: launcher ? "fixed" : "static",
          inset: launcher ? 0 : undefined,
          background: launcher ? "rgb(0 0 0 / 0.45)" : undefined,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          font: "13px/1.4 system-ui, sans-serif",
          color: "#f2f2f3",
        }}
      >
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 10,
            padding: "14px 16px",
            borderRadius: 12,
            background: "#17181c",
            border: "1px solid #34363d",
            maxWidth: 320,
          }}
        >
          <span>
            {launcher
              ? "Flux hit a problem and could not draw the launcher."
              : "This widget hit a problem."}
          </span>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                padding: "6px 12px",
                borderRadius: 8,
                border: "1px solid #4a4d57",
                background: "#26282e",
                color: "inherit",
                cursor: "pointer",
              }}
            >
              Reload
            </button>
            {launcher && (
              <button
                type="button"
                onClick={() => void hideWindow()}
                style={{
                  padding: "6px 12px",
                  borderRadius: 8,
                  border: "1px solid transparent",
                  background: "transparent",
                  color: "inherit",
                  cursor: "pointer",
                }}
              >
                Close
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
}
