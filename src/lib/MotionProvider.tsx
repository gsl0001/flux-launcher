import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useReducedMotion } from "framer-motion";

import { buildMotion, resolveMotion, type MotionVocabulary } from "./motion";

/**
 * Supplies the motion vocabulary built from the user's chosen preset.
 *
 * A context rather than a module constant because the preset is a setting: the
 * vocabulary has to change under a running app the moment it is picked, which a
 * module-level object cannot do. Memoised on the name so switching presets
 * rebuilds once rather than on every render of every animated component.
 *
 * The default value is a real vocabulary rather than `null`, so a component
 * rendered outside the provider — a portal, a test, a view mounted before the
 * config lands — animates on the default preset instead of crashing.
 */
const MotionContext = createContext<MotionVocabulary>(buildMotion(resolveMotion("subtle")));

export function MotionProvider({ name, children }: { name: string; children: ReactNode }) {
  // Read here as well as by `MotionConfig`: the entrance's transform strings
  // are outside what MotionConfig drops (see `buildMotion`).
  const reduced = useReducedMotion() ?? false;
  const value = useMemo(() => buildMotion(resolveMotion(name), reduced), [name, reduced]);
  return <MotionContext.Provider value={value}>{children}</MotionContext.Provider>;
}

export function useMotion(): MotionVocabulary {
  return useContext(MotionContext);
}
