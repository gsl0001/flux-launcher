import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { themeSender } from "../bridge";
import type { BoardMessage } from "../CardBoard";
import { frameOf, type PartKey } from "../parts";
import type { Mode, ShellKey } from "../selectMessages";
import type { BuilderState } from "../state";
import { composeFile, splitFile } from "../themeFile";
import { downloadTheme, readThemeFile } from "./fileActions";
import { Inspector } from "./Inspector";
import { PartsTree } from "./PartsTree";
import { Previews, type View } from "./Previews";
import { useBuilderState } from "./useBuilderState";
import { useSelection } from "./useSelection";

const DOCS_URL = "https://github.com/gsl0001/flux-launcher/blob/master/docs/widget-themes.md";

type Notice = { kind: "saved"; fileName: string } | { kind: "problem"; text: string } | { kind: "full" };

export function BuilderApp() {
  const { state, edit, undo, redo, open: openState, canUndo, canRedo } = useBuilderState();
  const [custom, setCustom] = useState("");
  const [board, setBoard] = useState<BoardMessage | null>(null);
  const [view, setView] = useState<View>("launcher");
  const [mode, setMode] = useState<Mode>("select");
  const [drawer, setDrawer] = useState(false);
  const launcher = useRef<HTMLIFrameElement>(null);
  const cards = useRef<HTMLIFrameElement>(null);
  // A shell key pressed while focus is in a preview frame, which passes it on.
  const onFrameKey = (key: ShellKey) => {
    if (key === "undo") undo();
    else if (key === "redo") redo();
    else {
      setDrawer(false);
      clear();
    }
  };
  const { selection, parts, pick, hover, clear } = useSelection(launcher, cards, mode, onFrameKey);

  const [notice, setNotice] = useState<Notice | null>(null);

  const file = useMemo(() => composeFile(state, custom), [state, custom]);
  // A note about the last download is about the text as it was then.
  useEffect(() => setNotice(null), [file]);

  const change = useCallback(
    (next: BuilderState) => {
      if (!edit(next)) setNotice({ kind: "full" });
    },
    [edit],
  );

  const open = async (chosen: File | undefined) => {
    if (!chosen) return;
    try {
      const opened = splitFile(await readThemeFile(chosen));
      openState(opened.state);
      setCustom(opened.custom);
      clear();
    } catch (e) {
      setNotice({ kind: "problem", text: `Could not read ${chosen.name}: ${String(e)}` });
    }
  };

  const download = () => {
    const result = downloadTheme(state.name, file);
    setNotice(result.ok ? { kind: "saved", fileName: result.fileName } : { kind: "problem", text: result.reason });
  };

  const send = useMemo(
    () =>
      themeSender(() =>
        [launcher.current?.contentWindow, cards.current?.contentWindow].filter((w): w is Window => !!w),
      ),
    [],
  );
  useEffect(() => {
    send(file);
  }, [send, file]);

  // The latest text, for a frame that finishes loading after the last edit.
  const latest = useRef(file);
  latest.current = file;
  const onFrameLoad = useCallback(() => send.now(latest.current), [send]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      setDrawer(false);
      clear();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [clear]);

  const onPick = (key: PartKey) => {
    setView(frameOf(key));
    setDrawer(false);
    pick(key);
  };
  const own = useMemo(() => new Set(Object.keys(state.parts) as PartKey[]), [state.parts]);

  return (
    <div className="flux-builder">
      <header className="fb-header">
        <h1>Flux theme builder</h1>
        <p>Click any part of the launcher or a widget card to change it, then download the theme file.</p>
        <div className="fb-toolbar">
          <label className="fb-button fb-file">
            Open a theme file…
            <input
              type="file"
              accept=".css,text/css"
              className="fb-visually-hidden"
              onChange={(e) => {
                void open(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </label>
          <button type="button" className="fb-button" disabled={!canUndo} aria-keyshortcuts="Control+Z" onClick={undo}>
            Undo
          </button>
          <button type="button" className="fb-button" disabled={!canRedo} aria-keyshortcuts="Control+Shift+Z Control+Y" onClick={redo}>
            Redo
          </button>
          <button type="button" className="fb-button fb-button-primary" onClick={download}>
            Download
          </button>
        </div>
        {notice?.kind === "problem" && (
          <p role="alert" className="fb-notice fb-notice-bad">
            Not saved: {notice.text}
          </p>
        )}
        {notice?.kind === "full" && (
          <p role="alert" className="fb-notice fb-notice-bad">
            That change was not made: the theme would hold more settings than the file can carry back into the builder.
            Reset a few parts first.
          </p>
        )}
        {notice?.kind === "saved" && (
          <p aria-live="polite" className="fb-notice">
            Saved {notice.fileName}. In Flux, Settings → Appearance → Import theme.{" "}
            <a href={DOCS_URL} target="_blank" rel="noreferrer">
              Theme docs
            </a>
          </p>
        )}
      </header>
      <main className="fb-panes" data-drawer={drawer ? "open" : "closed"}>
        <nav id="fb-parts" aria-label="Parts list" className="fb-pane fb-parts-pane">
          <PartsTree
            launcher={parts.launcher}
            cards={parts.cards}
            own={own}
            selected={selection?.key ?? null}
            onPick={onPick}
            onHover={hover}
          />
        </nav>
        <section aria-label="Preview" className="fb-pane fb-preview-pane">
          <Previews
            launcherRef={launcher}
            cardsRef={cards}
            boardHeight={board?.height ?? null}
            onBoard={setBoard}
            onFrameLoad={onFrameLoad}
            view={view}
            onView={setView}
            mode={mode}
            onMode={setMode}
            drawerOpen={drawer}
            onDrawer={setDrawer}
          />
        </section>
        <aside aria-label="Inspector" className="fb-pane fb-inspector-pane">
          <Inspector
            state={state}
            onChange={change}
            reported={board?.tokens ?? null}
            custom={custom}
            file={file}
            onCustom={setCustom}
            selection={selection}
            onBack={clear}
          />
        </aside>
      </main>
    </div>
  );
}
