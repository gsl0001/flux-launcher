import { useEffect, useRef, useState, type RefObject } from "react";

import { BOARD_MESSAGE } from "../bridge";
import type { BoardMessage } from "../CardBoard";

/** The launcher frame keeps one of these real sizes, so Flux's own breakpoints
 *  apply, and is scaled down to the column with a transform. */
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

function Choice<T extends string>({
  legend,
  name,
  value,
  options,
  onChange,
}: {
  legend: string;
  name: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (next: T) => void;
}) {
  return (
    <fieldset role="radiogroup" className="fb-choice">
      <legend>{legend}</legend>
      {options.map((o) => (
        <label key={o.value}>
          <input type="radio" name={name} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} />
          <span>{o.label}</span>
        </label>
      ))}
    </fieldset>
  );
}

export function Previews({
  launcherRef,
  cardsRef,
  boardHeight,
  onBoard,
  onFrameLoad,
}: {
  launcherRef: RefObject<HTMLIFrameElement | null>;
  cardsRef: RefObject<HTMLIFrameElement | null>;
  boardHeight: number | null;
  onBoard: (message: BoardMessage) => void;
  onFrameLoad: () => void;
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

  return (
    <>
      <section aria-labelledby="fb-launcher-h" className="fb-card">
        <h2 id="fb-launcher-h">Launcher</h2>
        <div className="fb-options">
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
        </div>
        <div ref={stage} className="fb-stage" style={{ height: realHeight * scale }}>
          <iframe
            ref={launcherRef}
            title="Launcher preview"
            src={`preview.html?${query}`}
            onLoad={onFrameLoad}
            className="fb-frame"
            style={{ width: realWidth, height: realHeight, transform: `scale(${scale})` }}
          />
        </div>
      </section>

      <section aria-labelledby="fb-cards-h" className="fb-card">
        <h2 id="fb-cards-h">Widget cards</h2>
        <iframe
          ref={cardsRef}
          title="Widget cards preview"
          src="cards.html"
          onLoad={onFrameLoad}
          className="fb-frame fb-cards"
          style={{ height: boardHeight ?? 600 }}
        />
      </section>
    </>
  );
}
