import type { ReactNode } from "react";

import { BARS } from "../../lib/a11y/contrast";
import {
  OPACITY_MAX, OPACITY_MIN, OPACITY_STEP, PART_WEIGHTS, SIZE_MAX, SIZE_MIN,
  opacityAllowed, withProp, type PartKey, type PartProp, type PartStyle, type PartWeight,
} from "../parts";
import type { Painted } from "../shared";
import { FONTS, RADIUS_MAX, type Font } from "../state";
import { alphaOf, contrastNote, shownOver, toHex, withAlpha } from "./colors";

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const toStep = (n: number, step: number) => Math.round(n / step) * step;
const BEHIND = "what is behind it";

function Row({
  id,
  label,
  isSet,
  onReset,
  note,
  children,
}: {
  id: string;
  label: string;
  isSet: boolean;
  onReset: () => void;
  note?: string | null;
  children: ReactNode;
}) {
  return (
    <div className="fb-part-row">
      <label htmlFor={id}>{label}</label>
      <div className="fb-inline">
        {children}
        {isSet ? (
          <button type="button" className="fb-link" aria-label={`Reset ${label}`} onClick={onReset}>
            Reset
          </button>
        ) : (
          <span className="fb-help">From theme</span>
        )}
      </div>
      {note && (
        <span id={`${id}-warn`} className="fb-warn">
          {note}
        </span>
      )}
    </div>
  );
}

/**
 * "Just this part": the part's own settings, written to `parts[key]`. Each
 * control starts from the element as the frame drew it. The limits keep the
 * file from failing Flux's check that the search field can be seen.
 */
export function PartInspector({
  partKey,
  style,
  painted,
  onChange,
}: {
  partKey: PartKey;
  style: PartStyle | undefined;
  painted: Painted;
  onChange: (next: PartStyle | undefined) => void;
}) {
  const put = <P extends PartProp>(prop: P, value: PartStyle[P]) => onChange(withProp(style, prop, value));
  const has = (prop: PartProp) => style?.[prop] !== undefined;
  const reset = (prop: PartProp) => () => put(prop, undefined);
  const described = (id: string, note: string | null) => (note ? `${id}-warn` : undefined);

  const ink = style?.color ?? painted.color;
  const fill = style?.background ?? painted.background;
  // A background of the part's own replaces its fill, so it shows over what is behind the part.
  const ground = style?.background ? shownOver(style.background, painted.behind) : painted.backdrop;
  const fillAlpha = toStep(alphaOf(fill) * 100, 5);
  const colorNote = style?.color ? contrastNote(style.color, ground, BARS.text, BEHIND) : null;
  const borderNote = style?.border ? contrastNote(style.border, ground, BARS.nonText, BEHIND) : null;
  const fillNote = style?.background ? contrastNote(ink, ground, BARS.text, "this background") : null;
  const size = style?.size ?? clamp(Math.round(painted.size), SIZE_MIN, SIZE_MAX);
  const radius = style?.radius ?? clamp(Math.round(painted.radius), 0, RADIUS_MAX);
  const opacity = style?.opacity ?? clamp(toStep(painted.opacity * 100, OPACITY_STEP), OPACITY_MIN, OPACITY_MAX);

  return (
    <div className="fb-part-props">
      <Row id="fb-part-color" label="Colour" isSet={has("color")} onReset={reset("color")} note={colorNote}>
        <input
          id="fb-part-color"
          type="color"
          value={toHex(ink)}
          aria-describedby={described("fb-part-color", colorNote)}
          onChange={(e) => put("color", e.target.value)}
        />
      </Row>

      <Row id="fb-part-background" label="Background" isSet={has("background")} onReset={reset("background")} note={fillNote}>
        <input
          id="fb-part-background"
          type="color"
          value={toHex(fill)}
          aria-describedby={described("fb-part-background", fillNote)}
          onChange={(e) => put("background", withAlpha(e.target.value, style?.background ? fillAlpha : 100))}
        />
        <input
          type="range"
          aria-label="Background opacity"
          min={0}
          max={100}
          step={5}
          value={fillAlpha}
          onChange={(e) => put("background", withAlpha(toHex(fill), Number(e.target.value)))}
        />
        <span aria-hidden="true" className="fb-value">{fillAlpha} %</span>
      </Row>

      <Row id="fb-part-border" label="Border colour" isSet={has("border")} onReset={reset("border")} note={borderNote}>
        <input
          id="fb-part-border"
          type="color"
          value={toHex(style?.border ?? painted.border)}
          aria-describedby={described("fb-part-border", borderNote)}
          onChange={(e) => put("border", e.target.value)}
        />
      </Row>

      <Row id="fb-part-font" label="Font" isSet={has("font")} onReset={reset("font")}>
        <select id="fb-part-font" value={style?.font ?? ""} onChange={(e) => put("font", e.target.value ? (e.target.value as Font) : undefined)}>
          <option value="">{painted.font ? `From theme (${painted.font.replace(" Variable", "")})` : "From theme"}</option>
          {FONTS.map((f) => (
            <option key={f} value={f} style={{ fontFamily: `"${f}"` }}>
              {f.replace(" Variable", "")}
            </option>
          ))}
        </select>
      </Row>

      <Row id="fb-part-size" label="Size" isSet={has("size")} onReset={reset("size")}>
        <input
          id="fb-part-size"
          type="range"
          min={SIZE_MIN}
          max={SIZE_MAX}
          step={1}
          value={size}
          onChange={(e) => put("size", Number(e.target.value))}
        />
        <span aria-hidden="true" className="fb-value">{size} px</span>
      </Row>

      <Row id="fb-part-weight" label="Weight" isSet={has("weight")} onReset={reset("weight")}>
        <select
          id="fb-part-weight"
          value={style?.weight ?? ""}
          onChange={(e) => put("weight", e.target.value ? (Number(e.target.value) as PartWeight) : undefined)}
        >
          <option value="">{`From theme (${painted.weight})`}</option>
          {PART_WEIGHTS.map((w) => (
            <option key={w} value={w}>
              {w}
            </option>
          ))}
        </select>
      </Row>

      <Row id="fb-part-radius" label="Corner radius" isSet={has("radius")} onReset={reset("radius")}>
        <input
          id="fb-part-radius"
          type="range"
          min={0}
          max={RADIUS_MAX}
          step={1}
          value={radius}
          onChange={(e) => put("radius", Number(e.target.value))}
        />
        <span aria-hidden="true" className="fb-value">{radius} px</span>
      </Row>

      {opacityAllowed(partKey) && (
        <Row id="fb-part-opacity" label="Opacity" isSet={has("opacity")} onReset={reset("opacity")}>
          <input
            id="fb-part-opacity"
            type="range"
            min={OPACITY_MIN}
            max={OPACITY_MAX}
            step={OPACITY_STEP}
            value={opacity}
            onChange={(e) => put("opacity", Number(e.target.value))}
          />
          <span aria-hidden="true" className="fb-value">{opacity} %</span>
        </Row>
      )}

      <button type="button" className="fb-button" disabled={!style} onClick={() => onChange(undefined)}>
        Reset part
      </button>
    </div>
  );
}
