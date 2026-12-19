import { opacityAllowed, splitKey, type PartKey, type PartMap, type PartStyle } from "./parts";
import type { Font } from "./state";

const MONO: readonly Font[] = ["JetBrains Mono Variable", "Geist Mono Variable"];

/** The same fallbacks the Type controls write after a family. */
export function fontFallback(font: Font): string {
  return MONO.includes(font) ? "ui-monospace, monospace" : "system-ui, sans-serif";
}

/** The selector a part's rule uses. `card` is the root's own part; every other
 *  part, `surface` included, is drawn inside the root. */
export function partSelector(key: PartKey): string {
  const { scope, part } = splitKey(key);
  if (scope === "launcher") return `[data-flux-window="launcher"] [data-lpart~="${part}"]`;
  return part === "card" ? `[data-card="${scope}"][data-part~="card"]` : `[data-card="${scope}"] [data-part~="${part}"]`;
}

export function partDeclarations(s: PartStyle): string[] {
  const out: string[] = [];
  if (s.color) out.push(`color: ${s.color};`);
  if (s.background) out.push(`background: ${s.background};`);
  if (s.border) out.push(`border-color: ${s.border};`);
  if (s.font) out.push(`font-family: "${s.font}", ${fontFallback(s.font)};`);
  if (s.size !== undefined) out.push(`font-size: ${s.size}px;`);
  if (s.weight !== undefined) out.push(`font-weight: ${s.weight};`);
  if (s.radius !== undefined) out.push(`border-radius: ${s.radius}px;`);
  if (s.opacity !== undefined) out.push(`opacity: ${s.opacity / 100};`);
  return out;
}

/** One rule per part, sorted by key so the file is stable. */
export function partRules(parts: PartMap): string {
  return (Object.keys(parts) as PartKey[])
    .sort()
    .map((key) => {
      const style = parts[key];
      if (!style) return "";
      const decls = partDeclarations(opacityAllowed(key) ? style : { ...style, opacity: undefined });
      return decls.length ? `${partSelector(key)} {\n${decls.map((d) => `  ${d}`).join("\n")}\n}\n` : "";
    })
    .join("");
}
