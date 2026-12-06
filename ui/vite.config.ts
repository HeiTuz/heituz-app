import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { resolveDevApiTarget } from "./dev/resolveDevApiTarget.mjs";
import { fixtureTailwindSources } from "./dev/fixtureTailwindSources.mjs";
import { preferTsSources } from "./dev/preferTsSources.mjs";

const apiTarget = resolveDevApiTarget();
console.log(`[heituz] /api proxy -> ${apiTarget.url} (source: ${apiTarget.source})`);

export default defineConfig({
  plugins: [
    ...(process.env.IMGGEN2_UI_RECEIPT_BUILD === "1" ? [fixtureTailwindSources()] : []),
    // build:server leaves .js next to lib/*.ts; the UI must read the .ts source (see dev/preferTsSources.mjs).
    preferTsSources(),
    react(), tailwindcss(),
  ],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: apiTarget.url,
        changeOrigin: false,
      },
      // Generated media lives on the API server, not in ui/public. Without
      // this the dev server answers /generated with its index.html and every
      // history thumbnail renders broken — which reads as a UI bug that
      // production does not have (server.ts serves /generated directly).
      "/generated": {
        target: apiTarget.url,
        changeOrigin: false,
      },
    },
  },
  // The retouch detection worker (src/lib/retouch/detect.worker.ts) must be a module worker: MediaPipe's wasm runtime is the
  // ES-module build. Vite's default worker format (iife) would start it as a classic worker.
  worker: { format: "es" },
  build: {
    outDir: "dist",
    manifest: true,
    sourcemap: process.env.VITE_SOURCEMAP === "1",
  },
});
