// The dashboard build. `fleet serve` runs it in memory on start; for UI work,
// run `bun x vite` in this directory and it proxies /api to a running serve.
import { defineConfig } from "vite";
import solid from "@solidjs/vite-plugin";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  root: import.meta.dirname,
  resolve: { tsconfigPaths: true },
  plugins: [solid(), tailwindcss()],
  server: { proxy: { "/api": "http://127.0.0.1:7070" } },
});
