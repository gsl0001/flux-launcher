import type { ReactNode } from "react";

import type { WidgetCard } from "../../lib/themeContract";
import { FONTS, RADIUS_MAX, SHAPES, type BuilderState, type Font, type FontSlot } from "../state";

/** Controls used on more than one tab, and by a picked part's shared settings. */

export function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="fb-field">
      <label htmlFor={id}>{label}</label>
      {children}
    </div>
  );
}

/** A segmented control made of native radios (styled by `.fb-choice`). */
export function Choice<T extends string>({
  legend,
  name,
  value,
  options,
  onChange,
}: {
  legend: string;
  name: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (next: T) => void;
}) {
  return (
    <fieldset role="radiogroup" className="fb-choice">
      <legend>{legend}</legend>
      {options.map((o) => (
        <label key={o.value}>
          <input type="radio" name={name} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} />
          <span>{o.label}</span>
        </label>
      ))}
    </fieldset>
  );
}

export function FontSelect({
  id,
  label,
  slot,
  fonts,
  onChange,
}: {
  id: string;
  label: string;
  slot: FontSlot;
  fonts: BuilderState["fonts"];
  onChange: (next: BuilderState["fonts"]) => void;
}) {
  return (
    <Field id={id} label={label}>
      <select
        id={id}
        value={fonts[slot] ?? ""}
        onChange={(e) => {
          const next = { ...fonts };
          if (e.target.value) next[slot] = e.target.value as Font;
          else delete next[slot];
          onChange(next);
        }}
      >
        <option value="">From base</option>
        {FONTS.map((f) => (
          <option key={f} value={f} style={{ fontFamily: `"${f}"` }}>
            {f.replace(" Variable", "")}
          </option>
        ))}
      </select>
    </Field>
  );
}

/** What the radius slider starts from when "From base" is turned off. */
const START_RADIUS = 12;

export function RadiusControl({
  id = "fb-radius",
  radius,
  onChange,
}: {
  id?: string;
  radius: number | null;
  onChange: (next: number | null) => void;
}) {
  return (
    <div className="fb-field">
      <label htmlFor={id}>Corner radius</label>
      <div className="fb-inline">
        <input
          id={id}
          type="range"
          min={0}
          max={RADIUS_MAX}
          step={1}
          disabled={radius === null}
          value={radius ?? START_RADIUS}
          onChange={(e) => onChange(Number(e.target.value))}
        />
        <span aria-hidden="true" className="fb-value">{radius === null ? "—" : `${radius} px`}</span>
        <label className="fb-check">
          <input
            type="checkbox"
            aria-label="Corner radius from base"
            checked={radius === null}
            onChange={(e) => onChange(e.target.checked ? null : START_RADIUS)}
          />
          From base
        </label>
      </div>
    </div>
  );
}

const SHAPE_LABELS = { rect: "Rectangle", rounded: "Rounded", circle: "Circle" } as const;

export function ShapeSelect({
  card,
  shapes,
  onChange,
}: {
  card: WidgetCard;
  shapes: BuilderState["shapes"];
  onChange: (next: BuilderState["shapes"]) => void;
}) {
  const id = `fb-shape-${card}`;
  return (
    <Field id={id} label={`${card} shape`}>
      <select
        id={id}
        value={shapes[card] ?? ""}
        onChange={(e) => {
          const next = { ...shapes };
          if (e.target.value) next[card] = e.target.value as (typeof SHAPES)[number];
          else delete next[card];
          onChange(next);
        }}
      >
        <option value="">From base</option>
        {SHAPES.map((s) => (
          <option key={s} value={s}>
            {SHAPE_LABELS[s]}
          </option>
        ))}
      </select>
    </Field>
  );
}
