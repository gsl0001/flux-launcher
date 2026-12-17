import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { themeSender } from "../bridge";
import type { BoardMessage } from "../CardBoard";
import { DEFAULT_STATE, type BuilderState } from "../state";
import { composeFile } from "../themeFile";
import { Controls } from "./Controls";
import { CssPanel } from "./CssPanel";
import { Previews } from "./Previews";

export function BuilderApp() {
  const [state, setState] = useState<BuilderState>(DEFAULT_STATE);
  const [custom, setCustom] = useState("");
  const [board, setBoard] = useState<BoardMessage | null>(null);
  const launcher = useRef<HTMLIFrameElement>(null);
  const cards = useRef<HTMLIFrameElement>(null);

  const file = useMemo(() => composeFile(state, custom), [state, custom]);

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
      </header>
      <main className="fb-main">
        <section aria-label="Controls" className="fb-controls">
          <Controls state={state} onChange={setState} reported={board?.tokens ?? null} />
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
