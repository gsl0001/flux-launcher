import conf from "../../src-tauri/tauri.conf.json";

/** Flux's CSP, so the builder's previews block exactly what Flux blocks. */
export const FLUX_CSP: string = conf.app.security.csp;

/** The frames get Flux's CSP as it is. The shell frames its own pages, which
 *  Flux's `frame-src` (asset.localhost only) would block. */
export function builderCsp(page: "frame" | "shell"): string {
  return page === "frame" ? FLUX_CSP : FLUX_CSP.replace(/frame-src [^;]*/, "frame-src 'self'");
}
