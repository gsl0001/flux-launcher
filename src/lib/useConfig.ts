import { useCallback, useEffect, useRef, useState } from "react";

import { getConfig, setConfig, type FluxConfig } from "./commands";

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

      const previous = latest.current;
      if (!previous) {
        setError("config is not loaded yet, refusing to overwrite it");
        return false;
      }

      const next = { ...previous, ...patch };
      latest.current = next;
      setConfigState(next);

      try {
        await setConfig(next);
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
