// Excalidraw loads its fonts from EXCALIDRAW_ASSET_PATH, or from a CDN when it is unset. The fonts are copied
// into public/excalidraw by scripts/excalidraw-fonts.mjs, so boards draw text offline. Imported before
// Excalidraw itself, so the path is set before anything asks for a font.
declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string | string[];
  }
}

window.EXCALIDRAW_ASSET_PATH = "/excalidraw/";

export {};
