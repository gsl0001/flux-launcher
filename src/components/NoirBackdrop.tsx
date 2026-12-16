/**
 * Signal noir's backdrop: the key visual behind the overlay (DESIGN.md › Art).
 * A rule-coloured grid, the aperture — every input line pinched through one
 * waist and fanned back out — and a band of contour ridges along the floor.
 *
 * Built so that nothing in it ever repaints. The art is drawn once into its
 * own layer. The motion is a lit copy of the signal lines seen through a slit
 * that sweeps across the screen: the slit moves one way and the copy inside it
 * the other, by the same amount, so the copy holds still on screen while the
 * window over it travels. Both are transforms on composited layers, so the
 * sweep costs the GPU a blend and the main thread nothing — where animating
 * stroke offsets re-rasterised a screen-sized SVG on every frame.
 *
 * Shown only under the Noir surface (`[data-flux-backdrop]` in theme.css);
 * decorative, so hidden from assistive tech.
 */
const f = (n: number) => n.toFixed(1);

function aperture() {
  let wire = "";
  let cyan = "";
  let hot = "";
  for (let i = 0; i < 52; i++) {
    const y = 40 + i * 18;
    const ya = 500 + (y - 500) * 0.06;
    const yo = 500 + (y - 500) * 0.8;
    const d = `M-20 ${f(y)}C420 ${f(y)} 520 ${f(ya)} 760 ${f(ya)}C1000 ${f(ya)} 1160 ${f(yo)} 1620 ${f(yo)}`;
    if (i === 25) hot = d;
    else if (i % 7 === 3) cyan += d;
    else wire += d;
  }
  return { wire, cyan, hot };
}

function ridges() {
  let back = "";
  let front = "";
  for (let d = 0; d < 8; d++) {
    const base = 830 + d * 22;
    let p = `M0 ${base}`;
    for (let x = 0; x <= 1600; x += 16) {
      const v =
        Math.exp(-Math.pow((x - 1150 - d * 24) / 280, 2)) * (0.6 + 0.2 * Math.sin(d * 1.7)) +
        0.1 * Math.abs(Math.sin(x / 41 + d));
      p += `L${x} ${f(base - v * 120)}`;
    }
    if (d === 7) front = p;
    else back += p;
  }
  return { back, front };
}

const FLOW = aperture();
const RIDGE = ridges();

/** One viewBox for both layers, so the lit copy lands exactly on the art. */
const ART = { viewBox: "0 0 1600 1000", preserveAspectRatio: "xMidYMid slice" } as const;

export function NoirBackdrop() {
  return (
    <div aria-hidden="true" data-flux-backdrop="" data-lpart="backdrop" className="pointer-events-none absolute inset-0 overflow-hidden">
      <svg data-flux-art="" className="absolute inset-0 h-full w-full" {...ART}>
        <defs>
          <pattern id="flux-grid" width="40" height="40" patternUnits="userSpaceOnUse">
            <path d="M40 0H0V40" fill="none" stroke="#14141f" strokeWidth="1" />
          </pattern>
          <pattern id="flux-grid-major" width="200" height="200" patternUnits="userSpaceOnUse">
            <path d="M-4 0H4M0 -4V4" stroke="#2a2a3d" strokeWidth="1" transform="translate(200 200)" />
            <path d="M-4 0H4M0 -4V4" stroke="#2a2a3d" strokeWidth="1" />
          </pattern>
        </defs>
        <rect width="1600" height="1000" fill="url(#flux-grid)" />
        <rect width="1600" height="1000" fill="url(#flux-grid-major)" />
        <g fill="none" strokeWidth="1">
          <path d={FLOW.wire} stroke="#1d1d2b" />
          <path d={FLOW.cyan} stroke="#27e8ff" strokeOpacity="0.22" />
          <path d={FLOW.hot} stroke="#ff2e88" strokeOpacity="0.55" strokeWidth="1.5" />
          <path d={RIDGE.back} stroke="#1d1d2b" />
          <path d={RIDGE.front} stroke="#27e8ff" strokeOpacity="0.3" />
        </g>
        {/* The aperture's waist: where every line meets, one hollow node. */}
        <circle cx="760" cy="500" r="5" fill="#08080d" stroke="#ff2e88" strokeOpacity="0.7" strokeWidth="1.5" />
        {/* Registration corners, the frame of the instrument. */}
        <g fill="none" stroke="#34344a" strokeWidth="1.5">
          <path d="M24 64V24H64" />
          <path d="M1536 24H1576V64" />
          <path d="M24 936V976H64" />
          <path d="M1576 936V976H1536" />
        </g>
      </svg>

      {/* The sweep: a slit, and the lit signal lines held still inside it. */}
      <div data-flux-sweep="" className="absolute inset-y-0 left-0">
        <svg data-flux-sweep-art="" className="absolute left-0 top-0 h-full" {...ART}>
          <g fill="none">
            <path d={FLOW.cyan} stroke="#27e8ff" strokeOpacity="0.85" strokeWidth="1.5" />
            <path d={FLOW.hot} stroke="#ff2e88" strokeWidth="2" />
            <path d={RIDGE.front} stroke="#27e8ff" strokeOpacity="0.8" strokeWidth="1.5" />
          </g>
        </svg>
      </div>

      {/* The waist's ripple, an HTML ring so its scale is a compositor
          transform; placed by the same slice mapping the art uses. */}
      <span data-flux-waist-ring="" className="absolute" />
    </div>
  );
}

export default NoirBackdrop;
