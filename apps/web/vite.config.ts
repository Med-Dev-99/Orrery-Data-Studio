import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    fs: { allow: ["../.."] },
    proxy: { "/api": "http://127.0.0.1:4173" },
  },
  worker: { format: "es" },
  build: { outDir: "dist", chunkSizeWarningLimit: 2500, sourcemap: false },
});
