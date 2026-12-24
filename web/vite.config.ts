import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { resolve } from "path";
import { precompressAssets } from "./build-compression";
import { minifyWebChunks, webVendorChunk } from "./build-chunks";
import { fontScalePostcssPlugin } from "./build-font-scale";

const devApiTarget =
  process.env.CODEX_DECK_DEV_API_URL?.trim() ||
  process.env.CODEX_DECK_API_TARGET?.trim() ||
  "http://localhost:12001";
const devWebPort = Number(process.env.CODEX_DECK_DEV_WEB_PORT || 12000);

export default defineConfig({
  plugins: [react(), tailwindcss(), minifyWebChunks(), precompressAssets()],
  root: resolve(__dirname),
  base: "/",
  css: {
    // The Appearance text size scales every font size in the app's CSS.
    postcss: { plugins: [fontScalePostcssPlugin()] },
  },
  resolve: {
    alias: {
      "@codex-deck/api": resolve(__dirname, "../api/storage.ts"),
      "@zuoyehaoduoa/wire": resolve(__dirname, "../wire/src/index.ts"),
    },
  },
  server: {
    port: devWebPort,
    proxy: {
      "/spritecubby": { target: devApiTarget, ws: true, changeOrigin: false },
      "/doc": { target: devApiTarget, changeOrigin: false, xfwd: true },
      "/api/": {
        target: devApiTarget,
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on("proxyReq", (proxyReq, req) => {
            if (req.url?.includes("/stream")) {
              proxyReq.setHeader("Cache-Control", "no-cache");
              proxyReq.setHeader("Connection", "keep-alive");
            }
          });
          proxy.on("proxyRes", (proxyRes, req) => {
            if (req.url?.includes("/stream")) {
              proxyRes.headers["cache-control"] = "no-cache";
              proxyRes.headers["x-accel-buffering"] = "no";
            }
          });
        },
      },
    },
  },
  build: {
    outDir: resolve(__dirname, "../dist/web"),
    emptyOutDir: true,
    // minifyWebChunks minifies everything except the isolated xterm chunk:
    // esbuild minification can break xterm's requestMode at runtime.
    minify: false,
    cssMinify: "esbuild",
    rollupOptions: {
      output: {
        manualChunks: webVendorChunk,
      },
    },
  },
});
