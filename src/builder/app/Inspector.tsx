import { useRef, useState, type KeyboardEvent } from "react";

import type { Selection } from "../selectMessages";
import type { BuilderState, ColorToken } from "../state";
import { Controls } from "./Controls";
import { CssPanel } from "./CssPanel";
import { LayoutTab } from "./LayoutTab";
import { PartPanel } from "./PartPanel";

const TABS = [
  { id: "theme", label: "Theme" },
  { id: "layout", label: "Layout" },
  { id: "css", label: "CSS" },
] as const;
type Tab = (typeof TABS)[number]["id"];

/** The right pane: the picked part, or the whole theme in three tabs (the ARIA tabs pattern). */
export function Inspector({
  state,
  onChange,
  reported,
  custom,
  file,
  onCustom,
  selection,
  onBack,
}: {
  state: BuilderState;
  onChange: (next: BuilderState) => void;
  reported: Record<ColorToken, string> | null;
  custom: string;
  file: string;
  onCustom: (next: string) => void;
  selection: Selection | null;
  onBack: () => void;
}) {
  const [tab, setTab] = useState<Tab>("theme");
  const buttons = useRef(new Map<Tab, HTMLButtonElement>());

  if (selection)
    return <PartPanel key={selection.key} state={state} onChange={onChange} reported={reported} selection={selection} onBack={onBack} />;

  const onKeyDown = (e: KeyboardEvent) => {
    const at = TABS.findIndex((t) => t.id === tab);
    const to =
      e.key === "ArrowRight" ? (at + 1) % TABS.length
      : e.key === "ArrowLeft" ? (at + TABS.length - 1) % TABS.length
      : e.key === "Home" ? 0
      : e.key === "End" ? TABS.length - 1
      : -1;
    if (to === -1) return;
    e.preventDefault();
    setTab(TABS[to].id);
    buttons.current.get(TABS[to].id)?.focus();
  };

  return (
    <div className="fb-inspector">
      <div role="tablist" aria-label="Theme settings" className="fb-tabs" onKeyDown={onKeyDown}>
        {TABS.map((t) => (
          <button
            key={t.id}
            ref={(el) => {
              if (el) buttons.current.set(t.id, el);
            }}
            type="button"
            role="tab"
            id={`fb-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={tab === t.id ? `fb-panel-${t.id}` : undefined}
            tabIndex={tab === t.id ? 0 : -1}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`fb-panel-${tab}`} aria-labelledby={`fb-tab-${tab}`} className="fb-tabpanel">
        {tab === "theme" && <Controls state={state} onChange={onChange} reported={reported} />}
        {tab === "layout" && <LayoutTab state={state} onChange={onChange} />}
        {tab === "css" && <CssPanel state={state} custom={custom} file={file} onCustom={onCustom} />}
      </div>
    </div>
  );
}
