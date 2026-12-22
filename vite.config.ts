import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { sentryVitePlugin } from "@sentry/vite-plugin";
import { resolve } from "node:path";
import { APPLE_TEAM_ID, appleLinkFile } from "./scripts/appleLinks";

// H3 (Dec 16): source maps are made only when SENTRY_AUTH_TOKEN is set (the live and preview builds), uploaded to
// Sentry, then deleted from dist: the repo and the site are public, so no .map file may be deployed (the workflows fail
// if one is left). The token is read here from the build step's environment, never put into VITE_* or the bundle.
const token = process.env.SENTRY_AUTH_TOKEN;

export default defineConfig({
  plugins: [
    react(),
    ...(token ? [sentryVitePlugin({
      org: "wrangler-productions", project: "portal-web", authToken: token,
      release: { name: process.env.VITE_SENTRY_RELEASE },
      sourcemaps: { delete: true }, // every map is removed from dist, also when the upload fails
      telemetry: false,
    })] : []),
    // App build N2: Apple's link file, only once the Team ID is set (scripts/appleLinks.ts).
    { name: "apple-link-file", generateBundle() { const f = appleLinkFile(process.env.APPLE_TEAM_ID || APPLE_TEAM_ID); if (f) this.emitFile({ type: "asset", fileName: ".well-known/apple-app-site-association", source: f }); } },
  ],
  base: "/",
  build: {
    // The browsers the site has always been built for (Vite 5's default). Vite 7's own default drops Safari 14 and 15.
    target: ["es2020", "edge88", "firefox78", "chrome87", "safari14"],
    sourcemap: token ? "hidden" : false,
    rollupOptions: {
      input: {
        main: resolve(__dirname, "index.html"),
        frametest: resolve(__dirname, "lab/frametest.html"),
        r1: resolve(__dirname, "lab/r1.html"),
        ios: resolve(__dirname, "lab/ios.html"),
        player: resolve(__dirname, "lab/player.html"),
      },
    },
  },
});
