import { useCallback, useEffect, useRef, useState } from "react";

import { getConfig, setConfig, type FluxConfig } from "./commands";

export interface UseConfig {
  /** `null` until the first load resolves, and after a load failure. */
  config: FluxConfig | null;
  /** Message from the last failed load or save; `null` while healthy. */
  error: string | null;
  /** Merges `patch` into the config and persists it, rolling back if the save fails. */
  update: (patch: Partial<FluxConfig>) => Promise<void>;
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
  const [config, setLoaded] = useState<FluxConfig | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Mirrors `config` so `update` can read the latest value without being
  // recreated on every change.
  const latest = useRef<FluxConfig | null>(config);
  latest.current = config;

  useEffect(() => {
    let live = true;
    getConfig().then(
      (cfg) => {
        if (!live) return;
        setLoaded(cfg);
        setError(null);
      },
      (e) => {
        if (!live) return;
        setLoaded(null);
        setError(message(e));
      },
    );
    return () => {
      live = false;
    };
  }, []);

  const update = useCallback(async (patch: Partial<FluxConfig>) => {
    const previous = latest.current;
    if (!previous) {
      setError("config is not loaded yet, refusing to overwrite it");
      return;
    }

    const next = { ...previous, ...patch };
    latest.current = next;
    setLoaded(next);

    try {
      await setConfig(next);
      setError(null);
    } catch (e) {
      latest.current = previous;
      setLoaded(previous);
      setError(message(e));
    }
  }, []);

  return { config, error, update };
}
