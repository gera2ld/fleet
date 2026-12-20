// The dashboard build. `fleet serve` runs it in memory on start; for UI work,
// run `bun x vite` in this directory and it proxies /api to a running serve.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, type Plugin } from "vite";
import solid from "@solidjs/vite-plugin";
import tailwindcss from "@tailwindcss/vite";

// The web app manifest, written at build time so its icons get hashed names
// ("Webmanifest and PWA", Notes). The icons come from web/icons.ts.
const manifest: Plugin = {
  name: "web-manifest",
  apply: "build",
  generateBundle() {
    const icon = (name: string) =>
      "/" +
      this.getFileName(
        this.emitFile({
          type: "asset",
          name,
          source: readFileSync(join(import.meta.dirname, "src/icons", name)),
        }),
      );
    const json = {
      name: "fleet",
      short_name: "fleet",
      id: "/", // installs are matched by id: never change it
      start_url: "/",
      scope: "/",
      display: "standalone",
      icons: [
        { src: icon("icon-192.png"), sizes: "192x192", type: "image/png" },
        { src: icon("icon-512.png"), sizes: "512x512", type: "image/png" },
        {
          src: icon("icon-maskable-512.png"),
          sizes: "512x512",
          type: "image/png",
          purpose: "maskable",
        },
      ],
    };
    this.emitFile({
      type: "asset",
      fileName: "manifest.webmanifest",
      source: JSON.stringify(json),
    });
  },
  transformIndexHtml: () => [
    { tag: "link", attrs: { rel: "manifest", href: "/manifest.webmanifest" }, injectTo: "head" },
  ],
};

export default defineConfig({
  root: import.meta.dirname,
  resolve: { tsconfigPaths: true },
  plugins: [solid(), tailwindcss(), manifest],
  server: { proxy: { "/api": "http://127.0.0.1:7070" } },
});
