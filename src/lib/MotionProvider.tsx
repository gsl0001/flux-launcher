import { createContext, useContext, useMemo, type ReactNode } from "react";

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
  const value = useMemo(() => buildMotion(resolveMotion(name)), [name]);
  return <MotionContext.Provider value={value}>{children}</MotionContext.Provider>;
}

export function useMotion(): MotionVocabulary {
  return useContext(MotionContext);
}
