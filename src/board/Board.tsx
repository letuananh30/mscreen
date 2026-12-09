import "./assetPath";
import { Excalidraw, exportToBlob, hashElementsVersion, loadFromBlob, MainMenu, serializeAsJSON, WelcomeScreen } from "@excalidraw/excalidraw";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, BinaryFiles, ExcalidrawInitialDataState } from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Images } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, isTauri, type Renamed } from "../lib/api";
import { useRevealWhen } from "../lib/reveal";
import "./board.css";

type SaveState = "saved" | "dirty" | "saving" | "error";

const SAVE_DELAY_MS = 800;
const SAVE_RETRY_MS = 3000;
/** Longest side of the board's picture (library card, Copy image); smaller drawings keep their size. */
const PREVIEW_MAX_PX = 2400;

const SAVE_LABEL: Record<SaveState, string> = {
  saved: "Saved",
  dirty: "Unsaved changes",
  saving: "Saving",
  error: "Save failed",
};

/** One opened board: `gen` changes on every load, so a scene from the board before is never saved over this one. */
interface Loaded {
  gen: number;
  initial: ExcalidrawInitialDataState;
}

interface Scene {
  gen: number;
  elements: readonly OrderedExcalidrawElement[];
  appState: AppState;
  files: BinaryFiles;
}

function boardName(path: string): string {
  return (path.split(/[\\/]/).pop() ?? path).replace(/\.excalidraw$/i, "");
}

/** What a save would change on disk. Scrolling, zooming and selecting alone do not count. */
function signature(elements: readonly OrderedExcalidrawElement[], appState: Partial<AppState>, files: BinaryFiles): string {
  return `${hashElementsVersion(elements)}|${Object.keys(files).length}|${appState.viewBackgroundColor ?? ""}`;
}

/** The page's light or dark theme (set on <html> by lib/theme from the app's setting), followed live. */
function usePageTheme(): "light" | "dark" {
  const read = (): "light" | "dark" => (document.documentElement.dataset.theme === "light" ? "light" : "dark");
  const [theme, setTheme] = useState(read);
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(read()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);
  return theme;
}

async function pictureOf(s: Scene): Promise<Uint8Array<ArrayBuffer> | null> {
  const elements = s.elements.filter((e) => !e.isDeleted);
  if (elements.length === 0) return null;
  const blob = await exportToBlob({
    elements,
    appState: { ...s.appState, exportBackground: true, exportWithDarkMode: false, exportScale: 1 },
    files: s.files,
    mimeType: "image/png",
    exportPadding: 16,
    maxWidthOrHeight: PREVIEW_MAX_PX,
  });
  return new Uint8Array(await blob.arrayBuffer());
}

export default function Board({ initialPath }: { initialPath: string | null }) {
  /** The board asked for; `boardPath` below is the one on screen, which follows renames. */
  const [path, setPath] = useState(initialPath);
  const [boardPath, setBoardPath] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [toast, setToast] = useState<string | null>(null);
  const theme = usePageTheme();

  const gen = useRef(0);
  const target = useRef<string | null>(null);
  const scene = useRef<Scene | null>(null);
  const savedSig = useRef("");
  const dirty = useRef(false);
  const saveTimer = useRef<number | undefined>(undefined);
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  const saveFailing = useRef(false);
  const toastTimer = useRef<number | undefined>(undefined);

  const showToast = (msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3000);
  };

  const doSave = () => {
    saveChain.current = saveChain.current.then(async () => {
      const s = scene.current;
      const to = target.current;
      if (!dirty.current || !s || !to || s.gen !== gen.current) return;
      dirty.current = false;
      setSaveState("saving");
      try {
        const json = serializeAsJSON(s.elements, s.appState, s.files, "local");
        await api.saveBoard(to, json, await pictureOf(s));
        savedSig.current = signature(s.elements, s.appState, s.files);
        saveFailing.current = false;
        setSaveState(dirty.current ? "dirty" : "saved");
      } catch (e) {
        setSaveState("error");
        if (String(e).includes("no longer exists")) {
          // Deleted from the library while open: saving would only fail again.
          showToast("This board was deleted, so changes are no longer saved");
          return;
        }
        dirty.current = true;
        if (!saveFailing.current) showToast(`Save failed, retrying: ${e}`);
        saveFailing.current = true;
        // A file locked by another program is usually released soon; keep trying until it saves.
        window.clearTimeout(saveTimer.current);
        saveTimer.current = window.setTimeout(doSave, SAVE_RETRY_MS);
      }
    });
    return saveChain.current;
  };

  const flush = () => {
    window.clearTimeout(saveTimer.current);
    return doSave();
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;

  const onChange = (forGen: number, elements: readonly OrderedExcalidrawElement[], appState: AppState, files: BinaryFiles) => {
    if (forGen !== gen.current) return;
    scene.current = { gen: forGen, elements, appState, files };
    if (signature(elements, appState, files) === savedSig.current) return;
    dirty.current = true;
    setSaveState("dirty");
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(doSave, SAVE_DELAY_MS);
  };

  // Load (or switch to) a board. The board on screen is saved first, to its own file.
  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    setLoadError(null);
    (async () => {
      try {
        const text = await api.loadBoard(path);
        const data = await loadFromBlob(new Blob([text], { type: "application/json" }), null, null);
        await flushRef.current();
        if (cancelled) return;
        gen.current += 1;
        target.current = path;
        scene.current = null;
        dirty.current = false;
        saveFailing.current = false;
        savedSig.current = signature(data.elements, data.appState, data.files);
        setBoardPath(path);
        setLoaded({ gen: gen.current, initial: { elements: data.elements, appState: data.appState, files: data.files } });
        setSaveState("saved");
      } catch (e) {
        if (!cancelled) setLoadError(`Could not open ${boardName(path)}: ${e}`);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [path]);

  useEffect(() => {
    const title = boardPath ? `${boardName(boardPath)} - mscreen` : "mscreen";
    document.title = title;
    if (isTauri) void getCurrentWindow().setTitle(title);
  }, [boardPath]);

  // The backend asks the open board window to switch boards instead of opening a second one.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let gone = false;
    void api.on<string>("board-open", (p) => setPath(p)).then((u) => (gone ? u() : (unlisten = u)));
    return () => {
      gone = true;
      unlisten?.();
    };
  }, []);

  // The library renamed the open board: save to its new name from now on, rather than bring back the old file.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let gone = false;
    const onRenamed = ({ from, to }: Renamed) => {
      if (target.current !== from) return;
      target.current = to;
      setBoardPath(to);
    };
    void api.on<Renamed>("capture-renamed", onRenamed).then((u) => (gone ? u() : (unlisten = u)));
    return () => {
      gone = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!isTauri) return;
    let unlisten: (() => void) | undefined;
    let gone = false;
    void getCurrentWindow()
      .onCloseRequested(async () => {
        await flushRef.current();
      })
      .then((u) => (gone ? u() : (unlisten = u)));
    return () => {
      gone = true;
      unlisten?.();
    };
  }, []);

  // Saves, brings the library forward and closes the board (closing saves again, a no-op once clean).
  const backToLibrary = async () => {
    await flush();
    await api.showLibrary();
    if (isTauri) await getCurrentWindow().close();
  };

  useRevealWhen(!!loaded || !!loadError || !path);

  const name = boardPath ? boardName(boardPath) : "";

  return (
    <div className="board">
      <div className="board-canvas">
        {loaded && !loadError ? (
          <Excalidraw
            key={loaded.gen}
            initialData={loaded.initial}
            onChange={(elements, appState, files) => onChange(loaded.gen, elements, appState, files)}
            theme={theme}
            name={name}
            autoFocus
            UIOptions={{
              canvasActions: { loadScene: false, saveToActiveFile: false, export: false, toggleTheme: false },
            }}
          >
            <MainMenu>
              <MainMenu.DefaultItems.SaveAsImage />
              <MainMenu.DefaultItems.SearchMenu />
              <MainMenu.DefaultItems.CommandPalette />
              <MainMenu.DefaultItems.Help />
              <MainMenu.DefaultItems.ClearCanvas />
              <MainMenu.Separator />
              <MainMenu.DefaultItems.ChangeCanvasBackground />
            </MainMenu>
            <WelcomeScreen>
              <WelcomeScreen.Hints.MenuHint />
              <WelcomeScreen.Hints.ToolbarHint />
              <WelcomeScreen.Hints.HelpHint />
              <WelcomeScreen.Center>
                <WelcomeScreen.Center.Heading>
                  Draw anything here. It is saved to {name}.excalidraw as you go.
                </WelcomeScreen.Center.Heading>
              </WelcomeScreen.Center>
            </WelcomeScreen>
          </Excalidraw>
        ) : (
          <div className="board-placeholder">{loadError ?? (path ? "Loading" : "No board selected")}</div>
        )}
        {toast && <div className="toast">{toast}</div>}
      </div>
      <div className="board-status">
        <span className="muted">{name}</span>
        <span className="spacer" />
        {loaded && <span className={`save-state ${saveState}`}>{SAVE_LABEL[saveState]}</span>}
        <button className="btn-link" onClick={() => void backToLibrary()} title="Save, close the board and show the library">
          <Images size={14} /> Library
        </button>
      </div>
    </div>
  );
}
