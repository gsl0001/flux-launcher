/**
 * The animated backdrop behind the launcher when it wears a widget theme
 * ("Launcher matches widget theme") — each theme's counterpart to Noir's key
 * visual. Three bare layers; `launcher-themes.css` gives them each theme's
 * shapes and motion, so a theme's backdrop is CSS and nothing else.
 *
 * Every layer is static paint moved only by `transform` and `opacity`, so the
 * compositor runs it without a repaint. Hidden overlays pause it with every
 * other animation (`data-flux-shown`); the instant preset and reduced motion
 * leave it still. Decorative, so hidden from assistive tech.
 */
export function ThemeBackdrop() {
  return (
    <div aria-hidden="true" data-flux-themebg="" data-lpart="backdrop" className="pointer-events-none absolute inset-0 overflow-hidden">
      <span data-lpart="backdrop-layer" data-layer="a" />
      <span data-lpart="backdrop-layer" data-layer="b" />
      <span data-lpart="backdrop-layer" data-layer="c" />
    </div>
  );
}

export default ThemeBackdrop;
