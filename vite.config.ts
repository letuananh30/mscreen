import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
// @ts-expect-error type error without @types/node package
import process from "node:process";
const host = process.env.TAURI_DEV_HOST;

/**
 * Always answers page loads with the full HTML, never "304 Not Modified". WebView2 keeps its HTTP cache across
 * runs, and once its copy of index.html was corrupted the editor window showed that garbage forever, because
 * Vite kept confirming it was still current.
 */
function freshHtml(): Plugin {
  return {
    name: "mscreen:fresh-html",
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        // Typed by hand: the project has no @types/node, so IncomingMessage carries no `headers`.
        const headers = (req as unknown as { headers: Record<string, string | string[] | undefined> }).headers;
        if (headers["sec-fetch-dest"] === "document") delete headers["if-none-match"];
        next();
      });
    },
  };
}

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react(), freshHtml()],

  // Excalidraw picks its React or Preact build from process.env.IS_PREACT, which Vite does not define.
  define: {
    "process.env.IS_PREACT": JSON.stringify("false"),
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    // Vite turns this on by itself only when it detects an AI agent, which changes the dependency cache hash: every
    // switch between an agent's shell and a normal terminal then re-bundles deps while the Tauri window is loading,
    // and the page can end up with two copies of React (blank window). Pinning it keeps the cache stable, and
    // the webview's errors show in the terminal.
    forwardConsole: true,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
