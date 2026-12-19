import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { themeSender } from "../bridge";
import type { BoardMessage } from "../CardBoard";
import { DEFAULT_STATE, type BuilderState } from "../state";
import { composeFile, splitFile } from "../themeFile";
import { Controls } from "./Controls";
import { LayoutTab } from "./LayoutTab";
import { CssPanel } from "./CssPanel";
import { downloadTheme, readThemeFile } from "./fileActions";
import { Previews } from "./Previews";

const DOCS_URL = "https://github.com/gsl0001/flux-launcher/blob/master/docs/widget-themes.md";

type Notice = { kind: "saved"; fileName: string } | { kind: "problem"; text: string };

export function BuilderApp() {
  const [state, setState] = useState<BuilderState>(DEFAULT_STATE);
  const [custom, setCustom] = useState("");
  const [board, setBoard] = useState<BoardMessage | null>(null);
  const launcher = useRef<HTMLIFrameElement>(null);
  const cards = useRef<HTMLIFrameElement>(null);

  const [notice, setNotice] = useState<Notice | null>(null);

  const file = useMemo(() => composeFile(state, custom), [state, custom]);
  // A note about the last download is about the text as it was then.
  useEffect(() => setNotice(null), [file]);

  const open = async (chosen: File | undefined) => {
    if (!chosen) return;
    try {
      const opened = splitFile(await readThemeFile(chosen));
      setState(opened.state);
      setCustom(opened.custom);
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

  return (
    <div className="flux-builder">
      <header className="fb-header">
        <h1>Flux theme builder</h1>
        <p>Design a theme for Flux, watch it on the real launcher and every widget card, then download the file.</p>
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
          <button type="button" className="fb-button fb-button-primary" onClick={download}>
            Download
          </button>
        </div>
        {notice?.kind === "problem" && (
          <p role="alert" className="fb-notice fb-notice-bad">
            Not saved: {notice.text}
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
      <main className="fb-main">
        <section aria-label="Controls" className="fb-controls">
          <Controls state={state} onChange={setState} reported={board?.tokens ?? null} />
          <LayoutTab state={state} onChange={setState} />
        </section>
        <div className="fb-work">
          <Previews
            launcherRef={launcher}
            cardsRef={cards}
            boardHeight={board?.height ?? null}
            onBoard={setBoard}
            onFrameLoad={onFrameLoad}
          />
          <CssPanel state={state} custom={custom} file={file} onCustom={setCustom} />
        </div>
      </main>
    </div>
  );
}
