// Copies Excalidraw's fonts next to the app's own files, so the board window draws text offline.
// Runs before `vite` and `vite build` (npm predev / prebuild); the copy is not tracked by git.
// Xiaolai (Chinese, 13 MB) is left out: Excalidraw loads it from its CDN only when such text is drawn.
import { cpSync, existsSync, readdirSync, rmSync } from "node:fs";

const source = "node_modules/@excalidraw/excalidraw/dist/prod/fonts";
const target = "public/excalidraw/fonts";
const skipped = new Set(["Xiaolai"]);

if (!existsSync(source)) {
  console.error(`excalidraw-fonts: ${source} is missing; run npm install`);
  process.exit(1);
}
rmSync(target, { recursive: true, force: true });
for (const family of readdirSync(source)) {
  if (!skipped.has(family)) cpSync(`${source}/${family}`, `${target}/${family}`, { recursive: true });
}
