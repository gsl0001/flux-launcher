/**
 * The Liquid theme's lens: a WebGL pass that bends a picture of what is behind
 * the card the way a thick slab of glass would.
 *
 * What makes Apple's Liquid Glass read as glass rather than as frosting is
 * refraction at the rim. The card is a slab whose edge rounds over like a
 * pebble; light passing through that curved bezel is bent outward, so the
 * last few millimetres of the card show what lies just *beyond* its edge,
 * squeezed in. Everything else follows from the same geometry:
 *
 * - The bezel's profile is a squircle, `h(t) = (1 - (1 - t)^4)^(1/4)`: flat
 *   across the middle, falling away steeply at the very edge. Its slope gives
 *   the surface normal, Snell's law (n ≈ 1.5) gives how far each ray is bent,
 *   and the bend times the glass's thickness is how far the picture moves.
 * - Red, green and blue bend by slightly different amounts (n = 1.49 / 1.50 /
 *   1.52), which is the thin colour fringe along the rim.
 * - The middle samples a blurred copy, the rim a sharp one: the lens is
 *   clear where it bends and soft where it is flat.
 * - The light comes from the top left. The rim facing it catches a bright
 *   line, the opposite rim a fainter one (light that crossed the slab), and
 *   the whole edge brightens a little at grazing angles (Fresnel).
 *
 * The picture comes from Rust (`wallpaper_region`) with a margin around the
 * card, so the rim has something beyond the edge to show. Nothing here runs
 * per frame: the card draws once, and again only when it moves, is resized or
 * the wallpaper changes.
 */

/** Device pixels of picture fetched beyond each edge of the window: room for
 *  the furthest a rim pixel is displaced plus the blur's reach. */
export const LENS_MARGIN = 72;

export interface LensShape {
  /** The card's box in canvas pixels. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Corner radius in canvas pixels. */
  radius: number;
  /** How wide the curved rim is, in canvas pixels. */
  bezel: number;
}

const VERT = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

/** One direction of a separable Gaussian. */
const BLUR = `#version 300 es
precision highp float;
uniform sampler2D u_tex;
uniform vec2 u_step;
in vec2 v_uv;
out vec4 o;
void main() {
  // 15 taps, sigma ~ 4.5 steps; the step is set so the blur's width is in
  // device pixels whatever the texture's size.
  float w[8] = float[8](0.0884, 0.0863, 0.0802, 0.0710, 0.0597, 0.0478, 0.0365, 0.0265);
  vec3 c = texture(u_tex, v_uv).rgb * w[0];
  for (int i = 1; i < 8; i++) {
    vec2 d = u_step * float(i);
    c += (texture(u_tex, v_uv + d).rgb + texture(u_tex, v_uv - d).rgb) * w[i];
  }
  o = vec4(c / 0.9044, 1.0);
}`;

const GLASS = `#version 300 es
precision highp float;
uniform sampler2D u_sharp;
uniform sampler2D u_soft;
uniform vec2 u_canvas;   // canvas size, px
uniform vec2 u_tex;      // picture size, px (canvas + 2 * margin)
uniform float u_margin;
uniform vec4 u_box;      // x, y, w, h in canvas px, top-left origin
uniform float u_radius;
uniform float u_bezel;
uniform float u_px;      // canvas px per CSS px, for widths that are optical
in vec2 v_uv;
out vec4 o;

// Rounded box whose corners are superellipses (|x|^4 + |y|^4 = 1): the
// continuous corner Apple draws, where the curve meets the straight edge
// without a jump in curvature.
float box(vec2 p, vec2 half_, float r) {
  vec2 q = abs(p) - half_ + r;
  vec2 m = max(q, 0.0) / max(r, 1e-3);
  return min(max(q.x, q.y), 0.0) + r * pow(pow(m.x, 4.0) + pow(m.y, 4.0), 0.25) - r;
}

// How far a ray is bent sideways by the bezel at depth t (0 = edge, 1 = flat),
// for refractive index n, as a fraction of the glass's thickness. The bezel is
// a quarter circle, h = sqrt(1 - (1 - t)^2): vertical at the very edge and
// easing to flat, so the bend fades across the whole rim rather than living
// in its last pixel.
float bend(float t, float n) {
  float u = 1.0 - t;
  float slope = u / sqrt(max(1.0 - u * u, 1e-4));
  float theta = atan(slope);
  float phi = asin(sin(theta) / n);
  return tan(theta - phi);
}

vec3 sampleAt(sampler2D s, vec2 canvasPx) {
  return texture(s, (canvasPx + u_margin) / u_tex).rgb;
}

void main() {
  vec2 p = vec2(v_uv.x, 1.0 - v_uv.y) * u_canvas;
  vec2 half_ = u_box.zw * 0.5;
  vec2 c = p - u_box.xy - half_;
  float r = min(u_radius, min(half_.x, half_.y));
  float sdf = box(c, half_, r);
  float aa = 0.75;
  float mask = 1.0 - smoothstep(-aa, aa, sdf);
  if (mask <= 0.0) { o = vec4(0.0); return; }

  // Outward normal of the outline, from the field's slope.
  float e = 0.5;
  vec2 g = vec2(box(c + vec2(e, 0.0), half_, r) - box(c - vec2(e, 0.0), half_, r),
                box(c + vec2(0.0, e), half_, r) - box(c - vec2(0.0, e), half_, r));
  vec2 nOut = length(g) > 1e-5 ? normalize(g) : vec2(0.0);

  float inside = max(-sdf, 0.0);
  float bezel = max(u_bezel, 1.0);
  float t = clamp(inside / bezel, 0.0, 1.0);
  float thick = bezel * 1.5;

  // Refraction, per channel. Capped: at the very edge the slope is vertical,
  // and an unbounded bend would reach past the margin of picture fetched.
  vec2 dR = nOut * min(bend(t, 1.49), 1.1) * thick;
  vec2 dG = nOut * min(bend(t, 1.50), 1.1) * thick;
  vec2 dB = nOut * min(bend(t, 1.53), 1.1) * thick;
  vec3 sharp = vec3(sampleAt(u_sharp, p + dR).r, sampleAt(u_sharp, p + dG).g, sampleAt(u_sharp, p + dB).b);
  vec3 soft = vec3(sampleAt(u_soft, p + dR).r, sampleAt(u_soft, p + dG).g, sampleAt(u_soft, p + dB).b);
  float edge = 1.0 - smoothstep(0.0, 1.0, t);
  vec3 col = mix(soft, sharp, edge * 0.65);

  // Vibrancy: the colour behind comes through richer than it is, then the
  // pane is dimmed so white type holds on any wallpaper.
  float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(lum), col, 1.4);
  col = col * 0.82 + 0.03;

  // Light from the top left. Apple's highlight gathers on the two corners on
  // that diagonal — strong where the rim faces the light, fainter on the far
  // corner where light that crossed the slab comes back out — and fades along
  // the straight edges between.
  vec2 L = normalize(vec2(-0.7, -0.72));
  float facing = dot(nOut, L);
  float lit = pow(max(facing, 0.0), 3.0) + 0.6 * pow(max(-facing, 0.0), 3.0);

  // The rim line: a hairline at the very edge, everywhere faint, bright where lit.
  float line = 1.0 - smoothstep(0.4 * u_px, 1.6 * u_px, inside);
  // The rounded-over bezel catching light across its width, tight to the edge.
  float sheen = pow(1.0 - t, 2.5);
  // Fresnel: the steeper the surface, the more of the sky it reflects.
  float fres = pow(1.0 - t, 4.0);

  col += vec3(1.0) * line * (0.22 + 0.7 * lit);
  col += vec3(1.0) * sheen * 0.22 * lit;
  col = mix(col, vec3(1.0), fres * 0.08);

  o = vec4(col * mask, mask);
}`;

function compile(gl: WebGL2RenderingContext, type: number, src: string) {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    throw new Error(`flux: lens shader: ${gl.getShaderInfoLog(s)}`);
  }
  return s;
}

function program(gl: WebGL2RenderingContext, frag: string) {
  const p = gl.createProgram()!;
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, VERT));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, frag));
  gl.bindAttribLocation(p, 0, "a_pos");
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error(`flux: lens program: ${gl.getProgramInfoLog(p)}`);
  }
  return p;
}

function texture(gl: WebGL2RenderingContext) {
  const t = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}

/** Splits `wallpaper_region`'s answer into its size and its RGBA. */
export function parseRegion(buf: ArrayBuffer) {
  const head = new DataView(buf, 0, 8);
  const width = head.getUint32(0, true);
  const height = head.getUint32(4, true);
  const pixels = new Uint8Array(buf, 8);
  if (pixels.length !== width * height * 4) throw new Error("flux: wallpaper region is the wrong size");
  return { width, height, pixels };
}

export class LiquidLens {
  private gl: WebGL2RenderingContext;
  private glass: WebGLProgram;
  private blur: WebGLProgram;
  private sharp: WebGLTexture;
  private soft: [WebGLTexture, WebGLTexture];
  private fbo: [WebGLFramebuffer, WebGLFramebuffer];
  private size = { width: 0, height: 0 };

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", { premultipliedAlpha: true, antialias: false, alpha: true });
    if (!gl) throw new Error("flux: no WebGL2 for the lens");
    this.gl = gl;
    this.glass = program(gl, GLASS);
    this.blur = program(gl, BLUR);

    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    this.sharp = texture(gl);
    this.soft = [texture(gl), texture(gl)];
    this.fbo = [gl.createFramebuffer()!, gl.createFramebuffer()!];
  }

  /** Takes a new picture of what is behind (`margin` px beyond each edge of
   *  the canvas) and blurs it once. */
  setPicture(width: number, height: number, pixels: Uint8Array, blurPx: number) {
    const gl = this.gl;
    // Uploaded top row first, so a texture v of 0 is the top of the picture —
    // the same way up as the canvas pixels the glass pass samples it with.
    gl.bindTexture(gl.TEXTURE_2D, this.sharp);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);

    if (this.size.width !== width || this.size.height !== height) {
      for (let i = 0; i < 2; i++) {
        gl.bindTexture(gl.TEXTURE_2D, this.soft[i]);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo[i]);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.soft[i], 0);
      }
      this.size = { width, height };
    }

    // Two passes each way: sharp -> soft0 (x) -> soft1 (y) -> soft0 (x) -> soft1 (y).
    const step = Math.max(blurPx / 4.5 / 2, 0.5);
    gl.useProgram(this.blur);
    gl.viewport(0, 0, width, height);
    const uStep = gl.getUniformLocation(this.blur, "u_step");
    gl.uniform1i(gl.getUniformLocation(this.blur, "u_tex"), 0);
    gl.activeTexture(gl.TEXTURE0);
    let src = this.sharp;
    for (let pass = 0; pass < 4; pass++) {
      const dst = pass % 2;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo[dst]);
      gl.bindTexture(gl.TEXTURE_2D, src);
      gl.uniform2f(uStep, pass % 2 === 0 ? step / width : 0, pass % 2 === 0 ? 0 : step / height);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      src = this.soft[dst];
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Draws the card's glass. `px` is canvas pixels per CSS pixel. */
  draw(shape: LensShape, px: number) {
    const gl = this.gl;
    const { width, height } = this.canvas;
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.glass);
    const u = (n: string) => gl.getUniformLocation(this.glass, n);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sharp);
    gl.uniform1i(u("u_sharp"), 0);
    gl.activeTexture(gl.TEXTURE1);
    // The last blur pass wrote soft[1].
    gl.bindTexture(gl.TEXTURE_2D, this.soft[1]);
    gl.uniform1i(u("u_soft"), 1);
    gl.uniform2f(u("u_canvas"), width, height);
    gl.uniform2f(u("u_tex"), this.size.width, this.size.height);
    gl.uniform1f(u("u_margin"), LENS_MARGIN);
    gl.uniform4f(u("u_box"), shape.x, shape.y, shape.width, shape.height);
    gl.uniform1f(u("u_radius"), shape.radius);
    gl.uniform1f(u("u_bezel"), shape.bezel);
    gl.uniform1f(u("u_px"), px);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /** Frees the GPU objects but keeps the context: a canvas hands back the same
   *  context to the next `getContext`, so losing it here would leave a
   *  remounted lens (React's development double mount, a theme switched off
   *  and on) with a dead context that compiles nothing. */
  dispose() {
    const gl = this.gl;
    gl.deleteProgram(this.glass);
    gl.deleteProgram(this.blur);
    gl.deleteTexture(this.sharp);
    this.soft.forEach((t) => gl.deleteTexture(t));
    this.fbo.forEach((f) => gl.deleteFramebuffer(f));
  }
}
