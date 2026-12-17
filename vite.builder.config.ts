import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, searchForWorkspaceRoot, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

import { builderCsp } from "./src/builder/csp";

/** Build only: `vite` dev needs inline scripts for its client. */
const csp: Plugin = {
  name: "flux-builder-csp",
  apply: "build",
  transformIndexHtml(html, ctx) {
    const page = ctx.path.endsWith("/builder/index.html") ? "shell" : "frame";
    return {
      html,
      tags: [
        { tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: builderCsp(page) }, injectTo: "head-prepend" },
      ],
    };
  },
};

export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss(), csp],
  publicDir: false,
  server: { fs: { allow: [searchForWorkspaceRoot(process.cwd()), realpathSync("node_modules")] } },
  build: {
    outDir: "dist-builder",
    emptyOutDir: true,
    assetsDir: "builder-assets",
    // The CSP's `font-src 'self'` refuses the data: URLs Vite would inline small fonts as.
    assetsInlineLimit: 0,
    rollupOptions: {
      input: {
        index: resolve("builder/index.html"),
        preview: resolve("builder/preview.html"),
        cards: resolve("builder/cards.html"),
      },
    },
  },
});
