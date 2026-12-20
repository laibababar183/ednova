import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import { buildManifest } from "./src/manifest.js";

/** Build ke aakhir mein dist/manifest.json likhta hai (.env ke API/website URL se; CON-02 Chrome MV3). */
function manifestPlugin(env) {
  return {
    name: "ednova-manifest",
    generateBundle() {
      const manifest = buildManifest({
        apiUrl: env.VITE_API_URL || "http://localhost:8000",
        webUrl: env.VITE_WEB_URL || "http://localhost:3000",
      });
      this.emitFile({
        type: "asset",
        fileName: "manifest.json",
        source: JSON.stringify(manifest, null, 2),
      });
    },
  };
}

// Do entries: popup (index.html) aur background service worker (background.js, manifest isi naam se dhoondta hai).
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  return {
    plugins: [react(), manifestPlugin(env)],
    build: {
      outDir: "dist",
      emptyOutDir: true,
      rollupOptions: {
        input: {
          popup: resolve(import.meta.dirname, "index.html"),
          background: resolve(import.meta.dirname, "src/background.js"),
        },
        output: {
          entryFileNames: (chunk) =>
            chunk.name === "background"
              ? "background.js"
              : "assets/[name]-[hash].js",
        },
      },
    },
    test: {
      environment: "jsdom",
      include: ["src/**/*.test.{js,jsx}"],
    },
  };
});
