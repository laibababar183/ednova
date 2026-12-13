import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Popup ko dist/ mein build karta hai; public/manifest.json wahan copy ho jata hai (CON-02: Chrome MV3).
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{js,jsx}"],
  },
});
