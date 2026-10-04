import { useId, useState, type ReactNode } from "react";

/**
 * The controls the nine Settings pages are built from (05, §4).
 *
 * They live here rather than in each page because §4 specifies the *same*
 * control types across pages — switch, radio, number, token list, path list,
 * segmented — and a page that drew its own switch would drift from the
 * 24 px-target and focus-ring rules AX-9 and AX-1 apply to all of them.
 *
 * Every one of them is a real control with a real accessible name: nothing here
 * relies on a `title` attribute to say what it is, and nothing is smaller than
 * 24 CSS px in either axis (AX-9, WCAG 2.2 AA 2.5.8).
 */

/** The one input recipe every text field on these pages uses. */
export const FIELD_CLASS =
  "h-10 rounded-lg border border-white/10 bg-black/25 px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus-visible:border-white/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]";

/** The small pressable used for add/remove/apply beside a list. */
export const BUTTON_CLASS =
  "flux-btn flex h-8 min-w-[2rem] items-center justify-center rounded-lg border border-white/10 bg-white/5 px-3 text-xs text-[var(--text-secondary)] transition hover:bg-white/10 hover:text-[var(--text-primary)] disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]";

/**
 * The switch, lifted out of `General.tsx` so all nine pages draw one switch.
 *
 * `describedBy` is QT-4's rule generalised: a control that is off because it
 * cannot be used says why in text a screen reader reaches, not only in a
 * `title`.
 */
export function Switch({
  checked,
  label,
  disabled = false,
  describedBy,
  onToggle,
}: {
  checked: boolean;
  label: string;
  disabled?: boolean;
  describedBy?: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={onToggle}
      className={`relative h-6 w-11 shrink-0 rounded-full border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] ${
        checked ? "border-[var(--accent)] bg-[var(--accent-soft)]" : "border-white/15 bg-white/5"
      } ${disabled ? "opacity-50" : ""}`}
    >
      <span
        aria-hidden="true"
        className="absolute top-1/2 h-4 w-4 -translate-y-1/2 rounded-full transition-all"
        style={{
          left: checked ? "calc(100% - 1.25rem)" : "0.25rem",
          background: checked ? "var(--accent)" : "rgb(255 255 255 / 0.4)",
        }}
      />
    </button>
  );
}

/**
 * A titled row with a description and a control on the right.
 *
 * The description is given an id and pointed at by the control, so the sentence
 * explaining a setting is part of the control's accessible description rather
 * than adjacent text a screen reader user has to go looking for.
 */
export function Row({
  title,
  description,
  children,
  control,
}: {
  title: string;
  description?: ReactNode;
  /** Rendered under the description — an inline note, a nested control. */
  children?: ReactNode;
  /** Given the description's id so it can point at it. */
  control: (describedBy: string | undefined) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm text-[var(--text-primary)]">{title}</p>
          {description && (
            <p id={id} className="text-xs text-[var(--text-secondary)]">
              {description}
            </p>
          )}
        </div>
        <div className="shrink-0 pt-0.5">{control(description ? id : undefined)}</div>
      </div>
      {children}
    </div>
  );
}

/** A switch row: the common case of `Row`. */
export function SwitchRow({
  title,
  description,
  checked,
  disabled,
  onToggle,
  children,
}: {
  title: string;
  description?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onToggle: () => void;
  children?: ReactNode;
}) {
  return (
    <Row
      title={title}
      description={description}
      control={(describedBy) => (
        <Switch
          checked={checked}
          label={title}
          disabled={disabled}
          describedBy={describedBy}
          onToggle={onToggle}
        />
      )}
    >
      {children}
    </Row>
  );
}

export interface Choice<T extends string> {
  value: T;
  label: string;
  hint?: string;
}

/**
 * A radio group, as a real `radiogroup` rather than a row of buttons.
 *
 * Arrow keys move between radios natively, which is what AX-8 asks of every
 * control: nothing here needs a hand-rolled roving tabindex.
 */
export function RadioGroup<T extends string>({
  legend,
  value,
  choices,
  onChange,
}: {
  legend: string;
  value: T;
  choices: ReadonlyArray<Choice<T>>;
  onChange: (next: T) => void;
}) {
  const name = useId();
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1 text-sm text-[var(--text-primary)]">{legend}</legend>
      {choices.map((choice) => (
        <label
          key={choice.value}
          className="flex min-h-[24px] cursor-pointer items-center gap-2.5 text-sm text-[var(--text-secondary)]"
        >
          <input
            type="radio"
            name={name}
            value={choice.value}
            checked={value === choice.value}
            onChange={() => onChange(choice.value)}
            className="h-4 w-4 accent-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
          />
          <span>
            {choice.label}
            {choice.hint && (
              <span className="ml-2 text-xs text-[var(--text-tertiary)]">{choice.hint}</span>
            )}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/**
 * The segmented picker — Overlay layout's two-way choice (ST-1's General row).
 *
 * A `radiogroup` again rather than a tab strip: the choice persists, so it is
 * a set of radios that happen to be drawn as a strip.
 */
export function Segmented<T extends string>({
  legend,
  value,
  choices,
  onChange,
}: {
  legend: string;
  value: T;
  choices: ReadonlyArray<Choice<T>>;
  onChange: (next: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={legend} className="flex gap-1.5">
      {choices.map((choice) => (
        <button
          key={choice.value}
          type="button"
          role="radio"
          aria-checked={value === choice.value}
          onClick={() => onChange(choice.value)}
          className={`h-9 rounded-lg border px-3 text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] ${
            value === choice.value
              ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
              : "border-white/10 bg-white/5 text-[var(--text-secondary)] hover:bg-white/10"
          }`}
        >
          {choice.label}
        </button>
      ))}
    </div>
  );
}

/**
 * A bounded number field that clamps on commit and says so (ST-7's rule for
 * "Maximum entries": out-of-range clamps with an inline note).
 *
 * The typed text is kept while it is being typed — a field that rewrote "1" to
 * "100" the moment the first digit landed would be unusable — and the clamp
 * happens on blur and on Enter.
 */
export function NumberField({
  label,
  value,
  min,
  max,
  suffix,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  suffix?: string;
  onCommit: (next: number) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const commit = () => {
    if (text === null) return;
    const typed = text.trim();
    // An emptied field is not an answer. `Number("")` is 0, so without this
    // clearing the box to retype it committed the minimum the instant focus
    // left — the value comes back rather than the field deciding for the user.
    if (typed === "") {
      setText(null);
      setNote(null);
      return;
    }
    const parsed = Number(typed);
    setText(null);
    if (!Number.isFinite(parsed)) {
      setNote(`${label} must be a number; it is still ${value}.`);
      return;
    }
    const clamped = Math.min(Math.max(Math.round(parsed), min), max);
    setNote(
      clamped === Math.round(parsed)
        ? null
        : `${label} has to be between ${min} and ${max}, so ${Math.round(parsed)} became ${clamped}.`,
    );
    if (clamped !== value) onCommit(clamped);
  };

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2">
        <input
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          aria-label={label}
          value={text ?? String(value)}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            }
          }}
          className={`${FIELD_CLASS} w-28 text-right`}
        />
        {suffix && <span className="text-xs text-[var(--text-tertiary)]">{suffix}</span>}
      </div>
      {/* Present before it has anything to say, so the clamp is announced
          rather than inserted (KB-14's rule, applied to validation). */}
      <p role="status" className="max-w-[22rem] text-right text-xs text-amber-200/75 empty:hidden">
        {note ?? ""}
      </p>
    </div>
  );
}

/** A slider with its value shown, for the placement gap and the dim. */
export function SliderRow({
  label,
  description,
  value,
  min,
  max,
  step = 1,
  format,
  onChange,
}: {
  label: string;
  description?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  format?: (v: number) => string;
  onChange: (next: number) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-4">
        <span className="text-sm text-[var(--text-primary)]">{label}</span>
        <span className="font-mono text-xs tabular-nums text-[var(--text-secondary)]">
          {format ? format(value) : value}
        </span>
      </div>
      {description && (
        <p id={id} className="text-xs text-[var(--text-secondary)]">
          {description}
        </p>
      )}
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        aria-describedby={description ? id : undefined}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-6 w-full cursor-pointer appearance-none rounded-full bg-transparent accent-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
      />
    </div>
  );
}

/**
 * The add/remove list behind "Excluded folders", "Excluded apps" and the
 * snippet exclusion list.
 *
 * `normalise` is where each caller's own rule lives — lower-casing an exe base
 * name, collapsing a nested path — and returning a string rejects the entry
 * with that reason inline rather than writing it (ST-2's "an invalid path is
 * refused inline").
 *
 * `options`, where a caller passes them, replaces the free-text field with a
 * `select` of exactly those choices. Audio favourites are the case that needs
 * it: a favourite is an `IMMDevice` id, which nobody types, and a list that
 * accepted anything would let a user save a device that is not on the machine.
 * A `select` is keyboard-operable as it stands (AX-8), which is why it is one
 * rather than a menu built out of buttons. `describe` renders a stored value
 * for the eye when the value itself is an id.
 *
 * `reorderable` adds Up and Down to each row, for the callers whose list is an
 * order rather than a set. Audio favourites are one: AU-5 cycles them in the
 * order they are stored, so which one is first is a setting, and without this
 * the only way to change it was to remove every favourite and add them back in
 * the order wanted. Buttons rather than a drag, on `QuickToggleOrder`'s reason:
 * AX-8 asks that every control be operable from the keyboard, and a drag handle
 * is the one interaction that is not. Off by default, because an exclusion list
 * is a set and offering to reorder one would be a control that changes nothing.
 */
export function EditableList({
  label,
  placeholder,
  items,
  emptyNote,
  optionsEmptyNote,
  options,
  describe,
  reorderable = false,
  normalise,
  onChange,
}: {
  label: string;
  placeholder: string;
  items: string[];
  emptyNote?: string;
  optionsEmptyNote?: string;
  options?: ReadonlyArray<Choice<string>>;
  describe?: (item: string) => string;
  reorderable?: boolean;
  normalise: (raw: string, existing: string[]) => { value: string } | { error: string };
  onChange: (next: string[]) => void;
}) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  const move = (from: number, to: number) => {
    if (to < 0 || to >= items.length) return;
    const next = [...items];
    const [row] = next.splice(from, 1);
    next.splice(to, 0, row);
    onChange(next);
  };

  const add = () => {
    const raw = draft.trim();
    if (!raw) return;
    const verdict = normalise(raw, items);
    if ("error" in verdict) {
      setError(verdict.error);
      return;
    }
    setError(null);
    setDraft("");
    onChange([...items, verdict.value]);
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        {options ? (
          <select
            value={draft}
            aria-label={`Add to ${label}`}
            disabled={options.length === 0}
            onChange={(e) => {
              setDraft(e.target.value);
              setError(null);
            }}
            className={`${FIELD_CLASS} min-w-0 flex-1`}
          >
            {/* `emptyNote` is about the list below, and a caller that has one
                is not thereby saying anything about a select with nothing left
                to offer, so the fall-back is the placeholder: a caller that
                says nothing about the empty select keeps whatever the
                placeholder is at the time, which is how a "still reading" one
                gets to render at all. */}
            <option value="">
              {options.length === 0 ? (optionsEmptyNote ?? placeholder) : placeholder}
            </option>
            {options.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </select>
        ) : (
          <input
            type="text"
            value={draft}
            aria-label={`Add to ${label}`}
            placeholder={placeholder}
            onChange={(e) => {
              setDraft(e.target.value);
              setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              add();
            }}
            className={`${FIELD_CLASS} min-w-0 flex-1`}
          />
        )}
        <button type="button" onClick={add} disabled={!draft.trim()} className={BUTTON_CLASS}>
          Add
        </button>
      </div>

      <p role="alert" className="text-xs text-red-300 empty:hidden">
        {error ?? ""}
      </p>

      {items.length === 0 ? (
        <p className="text-xs text-[var(--text-tertiary)]">{emptyNote ?? "Nothing here yet."}</p>
      ) : (
        <ul aria-label={label} className="flex flex-col gap-1">
          {items.map((item, index) => (
            <li
              key={item}
              className="flex items-center justify-between gap-3 rounded-lg border border-white/10 bg-black/20 px-3 py-1.5"
            >
              <span className="min-w-0 truncate font-mono text-xs text-[var(--text-secondary)]">
                {describe ? describe(item) : item}
              </span>
              <span className="flex shrink-0 items-center gap-1">
                {reorderable && (
                  <>
                    <button
                      type="button"
                      aria-label={`Move ${describe ? describe(item) : item} up in ${label}`}
                      disabled={index === 0}
                      onClick={() => move(index, index - 1)}
                      className={BUTTON_CLASS}
                    >
                      Up
                    </button>
                    <button
                      type="button"
                      aria-label={`Move ${describe ? describe(item) : item} down in ${label}`}
                      disabled={index === items.length - 1}
                      onClick={() => move(index, index + 1)}
                      className={BUTTON_CLASS}
                    >
                      Down
                    </button>
                  </>
                )}
                <button
                  type="button"
                  aria-label={`Remove ${describe ? describe(item) : item} from ${label}`}
                  onClick={() => onChange(items.filter((entry) => entry !== item))}
                  className="h-6 shrink-0 rounded-md px-2 text-xs text-[var(--text-tertiary)] transition hover:bg-white/10 hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
                >
                  Remove
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A read-only row: the label, and the fact. Used all over Diagnostics. */
export function Readout({
  label,
  value,
  mono = true,
}: {
  label: string;
  value: ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-white/5 py-1.5 last:border-b-0">
      <span className="text-xs text-[var(--text-secondary)]">{label}</span>
      <span
        className={`shrink-0 text-xs text-[var(--text-primary)] ${mono ? "font-mono tabular-nums" : ""}`}
      >
        {value}
      </span>
    </div>
  );
}

/** Bytes, in the units a person reads. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 && unit > 0 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/** Milliseconds, or an em dash when there is no sample yet. */
export function formatMs(ms: number | undefined): string {
  return ms === undefined ? "—" : `${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms`;
}
