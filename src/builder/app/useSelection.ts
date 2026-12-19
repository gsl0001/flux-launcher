import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

import { frameOf, type PartKey } from "../parts";
import {
  HIGHLIGHT_MESSAGE, MODE_MESSAGE, readKey, readParts, readSelect,
  type HighlightMessage, type Mode, type ModeMessage, type Selection, type ShellKey,
} from "../selectMessages";

type Owner = "launcher" | "cards";
const OWNERS: readonly Owner[] = ["launcher", "cards"];
type FrameRef = RefObject<HTMLIFrameElement | null>;

/**
 * The shell's side of picking parts: what each frame renders, which part is
 * picked, and the outline and pointer mode each frame is told to show. Only
 * the two preview frames, from this origin, are listened to.
 */
export function useSelection(launcher: FrameRef, cards: FrameRef, mode: Mode, onKey?: (key: ShellKey) => void) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const keyHandler = useRef(onKey);
  keyHandler.current = onKey;
  const [parts, setParts] = useState<Record<Owner, PartKey[]>>({ launcher: [], cards: [] });
  const picked = useRef<PartKey | null>(null);
  picked.current = selection?.key ?? null;
  const currentMode = useRef(mode);
  currentMode.current = mode;

  const frame = useCallback(
    (owner: Owner) => (owner === "launcher" ? launcher : cards).current?.contentWindow ?? null,
    [launcher, cards],
  );
  const send = useCallback(
    (owner: Owner, message: HighlightMessage | ModeMessage) => frame(owner)?.postMessage(message, location.origin),
    [frame],
  );
  const outline = useCallback((owner: Owner, key: PartKey | null) => send(owner, { type: HIGHLIGHT_MESSAGE, key }), [send]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== location.origin || !e.source) return;
      const owner = OWNERS.find((o) => frame(o) === e.source);
      if (!owner) return;
      const pressed = readKey(e.data);
      if (pressed) return keyHandler.current?.(pressed);
      const chosen = readSelect(e.data);
      if (chosen) {
        if (frameOf(chosen.key) !== owner) return;
        const next = { key: chosen.key, shared: chosen.shared, painted: chosen.painted };
        if (chosen.refresh) return setSelection((prev) => (prev?.key === next.key ? next : prev));
        setSelection(next);
        for (const o of OWNERS) outline(o, o === owner ? chosen.key : null);
        return;
      }
      const listed = readParts(e.data);
      if (!listed) return;
      setParts((prev) => ({ ...prev, [owner]: listed.keys.filter((k) => frameOf(k) === owner) }));
      // A frame lists its parts when it (re)loads: tell it the mode and the
      // outline again, and have it read the picked part afresh and follow it.
      send(owner, { type: MODE_MESSAGE, mode: currentMode.current });
      const key = picked.current;
      if (!key || frameOf(key) !== owner) return;
      if (listed.keys.includes(key)) send(owner, { type: HIGHLIGHT_MESSAGE, key, select: true, refresh: true });
      else outline(owner, key);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [frame, send, outline]);

  useEffect(() => {
    for (const o of OWNERS) send(o, { type: MODE_MESSAGE, mode });
  }, [mode, send]);

  const pick = useCallback((key: PartKey) => send(frameOf(key), { type: HIGHLIGHT_MESSAGE, key, select: true }), [send]);
  const hover = useCallback(
    (key: PartKey | null) => {
      const keep = picked.current;
      for (const o of OWNERS) outline(o, key && frameOf(key) === o ? key : keep && frameOf(keep) === o ? keep : null);
    },
    [outline],
  );
  const clear = useCallback(() => {
    setSelection(null);
    for (const o of OWNERS) outline(o, null);
  }, [outline]);

  return { selection, parts, pick, hover, clear };
}
