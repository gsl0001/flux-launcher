import { useEffect, useRef, useState, type RefObject } from "react";

import { BOARD_MESSAGE } from "../bridge";
import type { BoardMessage } from "../CardBoard";
import type { Mode } from "../selectMessages";
import { Choice } from "./sharedControls";

/** The launcher frame keeps one of these real sizes, so Flux's own breakpoints
 *  apply, and is scaled down to the pane with a transform. */
const SCREENS = {
  standard: { label: "Standard", width: 1280, height: 800 },
  short: { label: "Short screen", width: 1280, height: 600 },
} as const;
type Screen = keyof typeof SCREENS;

const LAYOUTS = [
  { value: "workbench", label: "Workbench" },
  { value: "sheet", label: "Sheet" },
] as const;
type Layout = (typeof LAYOUTS)[number]["value"];

const TABS = [
  { value: "workbench", label: "Workbench" },
  { value: "apps", label: "All apps" },
  { value: "workspaces", label: "Workspaces" },
  { value: "files", label: "Files" },
] as const;
type Tab = (typeof TABS)[number]["value"];

export type View = "launcher" | "cards";
const VIEWS = [
  { value: "launcher", label: "Launcher" },
  { value: "cards", label: "Widgets" },
] as const;
const MODES = [
  { value: "select", label: "Select" },
  { value: "interact", label: "Interact" },
] as const;

/**
 * The middle pane. Both frames stay loaded and keep running; the one not shown
 * is only made invisible, so it still lays out, posts its board and lists its parts.
 */
export function Previews({
  launcherRef,
  cardsRef,
  boardHeight,
  onBoard,
  onFrameLoad,
  view,
  onView,
  mode,
  onMode,
  drawerOpen,
  onDrawer,
}: {
  launcherRef: RefObject<HTMLIFrameElement | null>;
  cardsRef: RefObject<HTMLIFrameElement | null>;
  boardHeight: number | null;
  onBoard: (message: BoardMessage) => void;
  onFrameLoad: () => void;
  view: View;
  onView: (next: View) => void;
  mode: Mode;
  onMode: (next: Mode) => void;
  drawerOpen: boolean;
  onDrawer: (open: boolean) => void;
}) {
  const [layout, setLayout] = useState<Layout>("workbench");
  const [tab, setTab] = useState<Tab>("workbench");
  const [screen, setScreen] = useState<Screen>("standard");
  const [width, setWidth] = useState(0);
  const stage = useRef<HTMLDivElement>(null);

  // The cards frame posts its size and what the base resolves each colour to.
  // Only its own window counts, and only from this origin.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== location.origin || e.source !== cardsRef.current?.contentWindow) return;
      const data = e.data as Partial<BoardMessage> | null;
      if (data?.type !== BOARD_MESSAGE || typeof data.height !== "number") return;
      onBoard(data as BoardMessage);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [cardsRef, onBoard]);

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const { width: realWidth, height: realHeight } = SCREENS[screen];
  const scale = width > 0 ? Math.min(1, width / realWidth) : 1;
  const query = `builder=1&layout=${layout}${layout === "workbench" && tab !== "workbench" ? `&tab=${tab}` : ""}`;
  const cardsHeight = boardHeight ?? 600;

  return (
    <>
      <div className="fb-preview-bar">
        <button
          type="button"
          className="fb-button fb-drawer-toggle"
          aria-controls="fb-parts"
          aria-expanded={drawerOpen}
          onClick={() => onDrawer(!drawerOpen)}
        >
          Parts
        </button>
        <Choice legend="Preview" name="fb-view" value={view} options={VIEWS} onChange={onView} />
        {view === "launcher" && (
          <>
            <Choice legend="Layout" name="fb-layout" value={layout} options={LAYOUTS} onChange={setLayout} />
            {layout === "workbench" && <Choice legend="View" name="fb-tab" value={tab} options={TABS} onChange={setTab} />}
            <Choice
              legend="Screen"
              name="fb-screen"
              value={screen}
              options={[
                { value: "standard", label: SCREENS.standard.label },
                { value: "short", label: SCREENS.short.label },
              ]}
              onChange={setScreen}
            />
          </>
        )}
        <Choice legend="Pointer" name="fb-mode" value={mode} options={MODES} onChange={onMode} />
      </div>
      <div ref={stage} className="fb-stage" style={{ height: view === "launcher" ? realHeight * scale : cardsHeight }}>
        <iframe
          ref={launcherRef}
          title="Launcher preview"
          src={`preview.html?${query}`}
          onLoad={onFrameLoad}
          tabIndex={view === "launcher" ? undefined : -1}
          className={`fb-frame${view === "launcher" ? "" : " fb-frame-off"}`}
          style={{ width: realWidth, height: realHeight, transform: `scale(${scale})` }}
        />
        <iframe
          ref={cardsRef}
          title="Widget cards preview"
          src="cards.html"
          onLoad={onFrameLoad}
          tabIndex={view === "cards" ? undefined : -1}
          className={`fb-frame fb-cards${view === "cards" ? "" : " fb-frame-off"}`}
          style={{ height: cardsHeight }}
        />
      </div>
    </>
  );
}
