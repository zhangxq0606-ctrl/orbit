import { defineConfig } from "vite";
import { resolve } from "node:path";

export default defineConfig({
  root: resolve(__dirname, "website"),
  base: "/",
  publicDir: resolve(__dirname, "website/public"),
  resolve: {
    alias: {
      "@orbit": resolve(__dirname, "src"),
    },
  },
  server: {
    port: 4175,
    strictPort: false,
    fs: {
      allow: [resolve(__dirname)],
    },
  },
  preview: {
    port: 4175,
  },
  build: {
    outDir: resolve(__dirname, "dist-website"),
    emptyOutDir: true,
    target: "es2022",
    assetsInlineLimit: 4096,
  },
});
