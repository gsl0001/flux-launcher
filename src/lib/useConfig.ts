import { useCallback, useEffect, useRef, useState } from "react";

import { listen } from "@tauri-apps/api/event";

import { WIDGETS_CHANGED_EVENT, getConfig, patchConfig, type FluxConfig } from "./commands";

export interface UseConfig {
  /** `null` until the first load resolves, and after a load failure. */
  config: FluxConfig | null;
  /** Message from the last failed load or save; `null` while healthy. */
  error: string | null;
  /**
   * Merges `patch` into the config and persists it, rolling back if the save
   * fails. Resolves `true` once the patch is on disk, `false` if it was not.
   */
  update: (patch: Partial<FluxConfig>) => Promise<boolean>;
}

/** Tauri rejects with a plain string; anything else is defensive. */
const message = (e: unknown): string =>
  typeof e === "string" ? e : e instanceof Error ? e.message : String(e);

/**
 * Loads the config once on mount and writes it back on every update.
 *
 * A failed load leaves `config` null and sets `error` rather than falling back
 * to defaults: writing a default over a file we could not read would silently
 * destroy the user's real settings.
 */
export function useConfig(): UseConfig {
  const [config, setConfigState] = useState<FluxConfig | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The newest config, readable without re-creating `update` on every change.
  const latest = useRef<FluxConfig | null>(null);
  // Writes run one at a time. Overlapping saves could otherwise land on disk
  // out of order, or roll back to a snapshot taken before a sibling update
  // committed — both leave the file disagreeing with what the UI shows.
  const queue = useRef<Promise<boolean>>(Promise.resolve(true));

  useEffect(() => {
    let live = true;
    getConfig().then(
      (cfg) => {
        if (!live) return;
        latest.current = cfg;
        setConfigState(cfg);
        setError(null);
      },
      (e) => {
        if (!live) return;
        latest.current = null;
        setConfigState(null);
        setError(message(e));
      },
    );
    return () => {
      live = false;
    };
  }, []);

  // The widgets announce their own writes; re-read so this window shows them.
  // Queued behind any pending save so a re-read cannot land between a save's
  // optimistic state and its write.
  useEffect(() => {
    let live = true;
    let stop: (() => void) | undefined;
    listen(WIDGETS_CHANGED_EVENT, () => {
      queue.current = queue.current.then(async () => {
        if (!live) return true;
        try {
          const cfg = await getConfig();
          if (live) {
            latest.current = cfg;
            setConfigState(cfg);
          }
        } catch {
          // Keep what is shown; the next save re-reads anyway.
        }
        return true;
      });
    })
      .then((off) => (live ? (stop = off) : off()))
      .catch(() => {});
    return () => {
      live = false;
      stop?.();
    };
  }, []);

  const update = useCallback((patch: Partial<FluxConfig>) => {
    // `next` is built when this write reaches the front of the queue, not when
    // it is enqueued, so it merges onto whatever the previous write committed.
    const run = queue.current.then(async () => {
      // Every attempt starts from "no error", so a failure is always a new
      // event even when it carries the same message as the last one. Consumers
      // latch a dismissed error by its text; without this clear, a second
      // disk-full with no successful save in between would set `error` to a
      // string it already held, React would see no change, and the strip the
      // failing view points at would never reappear.
      setError(null);

      if (!latest.current) {
        setError("config is not loaded yet, refusing to overwrite it");
        return false;
      }
      // Shown at once, then replaced by what Rust says is on disk. Only the
      // patch is sent: the widgets write their own fields (positions, pins,
      // columns, tools) straight to disk, and a whole-config save from this
      // window's copy reverted them, even when the copy was re-read first,
      // because the write could land between the read and the save.
      const previous = latest.current;
      const optimistic = { ...previous, ...patch };
      latest.current = optimistic;
      setConfigState(optimistic);

      try {
        const saved = await patchConfig(patch);
        latest.current = saved;
        setConfigState(saved);
        setError(null);
        return true;
      } catch (e) {
        latest.current = previous;
        setConfigState(previous);
        setError(message(e));
        return false;
      }
    });

    // The chain link swallows rejections so one failure can't poison every
    // later update; callers still see the original rejection via `run`.
    queue.current = run.catch(() => false);
    return run;
  }, []);

  return { config, error, update };
}
