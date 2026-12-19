import { THEME_REFUSAL_TEXT } from "../../lib/widgetTheme";
import { builderTheme } from "../bridge";
import { generateCss } from "../themeFile";
import type { BuilderState } from "../state";

/** The custom CSS box. Its own undo wins over the shell's Ctrl+Z. */
export const CUSTOM_CSS_ID = "fb-custom";

/** What Flux would say about the whole file, by the validator Flux runs. */
export function verdictFor(file: string): { ok: true } | { ok: false; reason: string } {
  const { refused } = builderTheme(file);
  return refused === null ? { ok: true } : { ok: false, reason: THEME_REFUSAL_TEXT[refused] };
}

export function CssPanel({
  state,
  custom,
  file,
  onCustom,
}: {
  state: BuilderState;
  custom: string;
  file: string;
  onCustom: (next: string) => void;
}) {
  const verdict = verdictFor(file);
  return (
    <section aria-labelledby="fb-css-h" className="fb-card">
      <h2 id="fb-css-h">CSS</h2>

      <h3 id="fb-generated-h">Generated</h3>
      <p id="fb-generated-help" className="fb-help">
        Written from the controls. It is rewritten whole on every change, so edit the box below instead.
      </p>
      <pre
        tabIndex={0}
        aria-labelledby="fb-generated-h"
        aria-describedby="fb-generated-help"
        className="fb-code"
        id="fb-generated"
      >
        {generateCss(state)}
      </pre>

      <label htmlFor={CUSTOM_CSS_ID} className="fb-label">
        Your CSS
      </label>
      <p id="fb-custom-help" className="fb-help">
        Your CSS is not in a layer, so it always beats the controls above.
      </p>
      <textarea
        id={CUSTOM_CSS_ID}
        className="fb-code fb-editor"
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        rows={10}
        aria-describedby="fb-custom-help fb-verdict"
        value={custom}
        onChange={(e) => onCustom(e.target.value)}
      />

      <p id="fb-verdict" role="status" className={verdict.ok ? "fb-verdict" : "fb-verdict fb-verdict-bad"}>
        {verdict.ok ? "Flux will accept this file." : `Flux would refuse this file. ${verdict.reason}`}
      </p>
    </section>
  );
}
