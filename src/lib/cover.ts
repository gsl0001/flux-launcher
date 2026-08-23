/**
 * Pulling a pair of colours out of an album cover.
 *
 * The Sound card washes itself in the artwork, and one averaged colour was the
 * first cut of that. Averaging is the wrong operation for the job: it walks
 * every pixel towards the middle, so a sleeve of black and hot pink comes back
 * a flat mauve that appears nowhere in the picture. What a person means by "the
 * colours of that cover" is the two they would name looking at it, which is a
 * question about how often a colour occurs, not about the mean.
 *
 * So this buckets and counts. Kept here as pure functions over raw pixel bytes
 * because a colour picker is exactly the kind of code that looks right and is
 * subtly wrong — off-by-one on a channel, a divide that drifts — and it is the
 * only part of the card a test can reach.
 */

/** How coarsely a channel is bucketed when colours are counted as "the same".
 *
 *  Five bits, so 32 levels a channel and 32,768 buckets. Finer than this and a
 *  gradient in the artwork scatters across neighbouring buckets and no colour
 *  ever wins; coarser and two colours a person can plainly tell apart collapse
 *  into one. */
const LEVELS = 32;
const STEP = 256 / LEVELS;

/** How far apart the two answers must be, as squared RGB distance.
 *
 *  Without this the second colour is almost always the first one a shade
 *  darker, because a photograph's most common colour is usually surrounded by
 *  near-misses of itself — and a gradient between two shades of the same thing
 *  is a flat fill that took twice the work. */
const APART = 60 * 60 * 3;

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

const distance = (a: Rgb, b: Rgb) =>
  (a.r - b.r) ** 2 + (a.g - b.g) ** 2 + (a.b - b.b) ** 2;

/** Perceived lightness, 0..1, on the usual weighting. */
export const luminance = ({ r, g, b }: Rgb) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

/**
 * The two colours a cover is mostly made of, most common first.
 *
 * `data` is RGBA as `getImageData` hands it over. Fully transparent pixels are
 * skipped — a logo on a transparent ground would otherwise vote for black.
 *
 * Returns one colour when the picture has nothing else far enough away from the
 * winner to be worth a second stop, and none at all when there is nothing to
 * look at. Callers draw a flat wash for the first case and no wash for the
 * second, rather than inventing a partner colour.
 */
export function dominantPair(data: Uint8ClampedArray | number[]): Rgb[] {
  const counts = new Map<number, { rgb: Rgb; n: number }>();

  for (let i = 0; i + 3 < data.length; i += 4) {
    if (data[i + 3] < 8) continue;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    // The bucket's own centre rather than the first pixel that landed in it, so
    // the answer does not depend on the order the picture was walked.
    const key =
      Math.floor(r / STEP) * LEVELS * LEVELS + Math.floor(g / STEP) * LEVELS + Math.floor(b / STEP);
    const seen = counts.get(key);
    if (seen) {
      seen.n += 1;
      continue;
    }
    counts.set(key, {
      n: 1,
      rgb: {
        r: Math.min(255, Math.floor(r / STEP) * STEP + STEP / 2),
        g: Math.min(255, Math.floor(g / STEP) * STEP + STEP / 2),
        b: Math.min(255, Math.floor(b / STEP) * STEP + STEP / 2),
      },
    });
  }

  const ranked = [...counts.values()].sort((a, b) => b.n - a.n);
  if (ranked.length === 0) return [];

  const first = ranked[0].rgb;
  const second = ranked.find((bucket) => distance(bucket.rgb, first) >= APART);
  return second ? [first, second.rgb] : [first];
}

/**
 * The pair as a CSS gradient, or `null` when there is nothing to draw.
 *
 * The alpha is fixed here rather than left to the caller: a cover that happens
 * to be white would otherwise wash the card out entirely, and one that is black
 * would do nothing at all. The darker of the two goes second, because a wash
 * that lightens towards the bottom of a card reads as a light leak rather than
 * as the record.
 */
export function coverGradient(pair: Rgb[], alpha = 0.42): string | null {
  if (pair.length === 0) return null;
  const rgba = ({ r, g, b }: Rgb, a: number) => `rgb(${r} ${g} ${b} / ${a})`;

  if (pair.length === 1) {
    return `radial-gradient(120% 100% at 12% 0%, ${rgba(pair[0], alpha)} 0%, transparent 70%)`;
  }

  const [light, dark] = [...pair].sort((a, b) => luminance(b) - luminance(a));
  return (
    `linear-gradient(145deg, ${rgba(light, alpha)} 0%, ` +
    `${rgba(dark, alpha * 0.8)} 55%, transparent 100%)`
  );
}
