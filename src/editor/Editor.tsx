import { getCurrentWindow } from "@tauri-apps/api/window";
import type Konva from "konva";
import { useEffect, useRef, useState } from "react";
import { api, isTauri, type Renamed } from "../lib/api";
import { isTextEntry } from "../lib/dom";
import { useNotices } from "../lib/notices";
import { useRevealWhen } from "../lib/reveal";
import type { LoadedCapture, Rect, Shape, ToolId } from "../types";
import { EditorStage, zoomAround, type DocState, type View } from "./EditorStage";
import { CAPTION_FONT, canvasToPng, captionLayout, renderLayer, withCaption } from "./exportPng";
import { intersect, roundRect, translateShape } from "./geometry";
import { useHistory } from "./history";
import { loadStyle, restyle, saveStyle, type StyleState } from "./style";
import { TOOLS, Toolbar, type ToolStyleKind } from "./Toolbar";
import "./editor.css";

type SaveState = "saved" | "dirty" | "saving" | "error";

const SAVE_RETRY_MS = 3000;

const SAVE_LABEL: Record<SaveState, string> = {
  saved: "Saved",
  dirty: "Unsaved changes",
  saving: "Saving",
  error: "Save failed",
};

function styleKindOf(tool: ToolId, selected: Shape | undefined): ToolStyleKind {
  switch (tool === "select" ? selected?.type : tool) {
    case "arrow":
    case "line":
    case "rect":
    case "ellipse":
    case "pen":
      return "stroke";
    case "text":
      return "text";
    case "step":
      return "step";
    case "highlight":
      return "highlight";
    default:
      return "none";
  }
}

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

export function Editor({ initialPath }: { initialPath: string | null }) {
  const [path, setPath] = useState(initialPath);
  const [cap, setCap] = useState<LoadedCapture | null>(null);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const hist = useHistory<DocState>({ shapes: [], crop: null, caption: "", captionOnImage: false });
  const doc = hist.present;
  const [tool, setTool] = useState<ToolId>("arrow");
  const [style, setStyle] = useState<StyleState>(loadStyle);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [view, setView] = useState<View>({ zoom: 1, x: 0, y: 0 });
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [cropDraft, setCropDraft] = useState<Rect | null>(null);
  const [spaceDown, setSpaceDown] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [toast, setToast] = useState<string | null>(null);
  /** The caption as typed; it goes into the history (and the file) when the field loses focus. */
  const [captionDraft, setCaptionDraft] = useState("");

  const wrapRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Konva.Stage>(null);
  const contentRef = useRef<Konva.Layer>(null);
  const fitPending = useRef(true);
  // True while the view is the automatic fit; a resize then refits instead of leaving the image in a corner.
  const autoFit = useRef(true);
  const lastSize = useRef(size);
  const seenVersion = useRef(hist.version);
  const dirty = useRef(false);
  const saveTimer = useRef<number | undefined>(undefined);
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  const saveFailing = useRef(false);
  const toastTimer = useRef<number | undefined>(undefined);

  const imgW = image?.naturalWidth ?? 0;
  const imgH = image?.naturalHeight ?? 0;
  const fullRect: Rect = { x: 0, y: 0, width: imgW, height: imgH };
  const bounds = doc.crop ?? fullRect;
  const selected = doc.shapes.find((s) => s.id === selectedId);

  // Save and export run from timers and event listeners, so they read the latest state through this ref.
  const latest = useRef({ cap, doc, bounds });
  latest.current = { cap, doc, bounds };

  const showToast = (msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), msg.length > 60 ? 5000 : 2000);
  };
  useNotices(showToast);

  const exportCurrent = async () => {
    const stage = stageRef.current;
    const layer = contentRef.current;
    if (!stage || !layer) throw new Error("Editor is not ready");
    const { doc: d, bounds: b } = latest.current;
    const canvas = renderLayer(stage, layer, roundRect(b));
    return canvasToPng(d.captionOnImage ? withCaption(canvas, d.caption) : canvas);
  };

  const doSave = () => {
    saveChain.current = saveChain.current.then(async () => {
      const { cap: c, doc: d } = latest.current;
      if (!dirty.current || !c) return;
      dirty.current = false;
      setSaveState("saving");
      try {
        const png = await exportCurrent();
        const doc = { ...c.doc, shapes: d.shapes, crop: d.crop, caption: d.caption, captionOnImage: d.captionOnImage };
        await api.saveCapture(c.path, doc, png);
        saveFailing.current = false;
        setSaveState(dirty.current ? "dirty" : "saved");
      } catch (e) {
        dirty.current = true;
        setSaveState("error");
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

  // Load (or switch to) a capture.
  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    setLoadError(null);
    (async () => {
      try {
        const c = await api.loadCapture(path);
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.src = c.originalUrl;
        await img.decode();
        if (cancelled) return;
        setCap(c);
        setImage(img);
        hist.reset({
          shapes: c.doc.shapes,
          crop: c.doc.crop,
          caption: c.doc.caption ?? "",
          captionOnImage: c.doc.captionOnImage ?? false,
        });
        setCaptionDraft(c.doc.caption ?? "");
        setSelectedId(null);
        setCropDraft(null);
        setTool((t) => (t === "crop" ? "arrow" : t));
        setSaveState("saved");
        fitPending.current = true;
      } catch (e) {
        if (!cancelled) setLoadError(`Could not open ${fileName(path)}: ${e}`);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [path, hist.reset]);

  useEffect(() => {
    const title = cap ? `${fileName(cap.path)} - mscreen` : "mscreen";
    document.title = title;
    if (isTauri) void getCurrentWindow().setTitle(title);
  }, [cap]);

  // Autosave after each edit, undo or redo.
  useEffect(() => {
    if (hist.version === seenVersion.current) return;
    seenVersion.current = hist.version;
    dirty.current = true;
    setSaveState("dirty");
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(doSave, 600);
  });

  // The backend asks an open editor to switch images instead of opening a second window.
  const openRef = useRef(async (_p: string) => {});
  openRef.current = async (p: string) => {
    await flush();
    setPath(p);
  };
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let gone = false;
    void api.on<string>("editor-open", (p) => void openRef.current(p)).then((u) => (gone ? u() : (unlisten = u)));
    return () => {
      gone = true;
      unlisten?.();
    };
  }, []);

  // The library renamed the open capture: save to its new name from now on, rather than bring back the old file.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let gone = false;
    const onRenamed = ({ from, to }: Renamed) => setCap((c) => (c && c.path === from ? { ...c, path: to } : c));
    void api.on<Renamed>("capture-renamed", onRenamed).then((u) => (gone ? u() : (unlisten = u)));
    return () => {
      gone = true;
      unlisten?.();
    };
  }, []);

  // Saves, brings the library forward and closes the editor (closing saves again, a no-op once clean).
  const backToLibrary = async () => {
    await flush();
    await api.showLibrary();
    if (isTauri) await getCurrentWindow().close();
  };

  const flushRef = useRef(flush);
  flushRef.current = flush;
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

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const r = entry.contentRect;
      setSize({ width: Math.floor(r.width), height: Math.floor(r.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fitTo = (r: Rect) => {
    if (size.width === 0 || r.width === 0) return;
    const pad = 24;
    const zoom = Math.min((size.width - pad * 2) / r.width, (size.height - pad * 2) / r.height, 1);
    autoFit.current = true;
    setView({
      zoom,
      x: Math.round((size.width - r.width * zoom) / 2 - r.x * zoom),
      y: Math.round((size.height - r.height * zoom) / 2 - r.y * zoom),
    });
  };

  useEffect(() => {
    if (fitPending.current && image && size.width > 0) {
      fitPending.current = false;
      fitTo(bounds);
    }
  });

  // Show the window once the image is fitted, so it never appears empty first.
  useRevealWhen(!!loadError || !path || (!!image && size.width > 0 && !fitPending.current));

  // On a window resize, refit an automatic view; keep a zoomed or panned one centred on the same spot.
  useEffect(() => {
    const prev = lastSize.current;
    if (prev.width === size.width && prev.height === size.height) return;
    lastSize.current = size;
    if (prev.width === 0 || !image || fitPending.current) return;
    if (autoFit.current) return fitTo(cropDraft ? fullRect : bounds);
    const dx = Math.round((size.width - prev.width) / 2);
    const dy = Math.round((size.height - prev.height) / 2);
    setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
  }, [size]);

  const userView = (next: (prev: View) => View) => {
    autoFit.current = false;
    setView(next);
  };

  const zoom = (kind: "in" | "out" | "fit" | "actual") => {
    if (kind === "fit") return fitTo(bounds);
    const cx = size.width / 2;
    const cy = size.height / 2;
    userView((v) => zoomAround(v, cx, cy, kind === "actual" ? 1 / v.zoom : kind === "in" ? 1.25 : 0.8));
  };

  const copy = async () => {
    try {
      const png = await exportCurrent();
      await api.copyPng(png);
      showToast("Copied to clipboard");
      void flush();
    } catch (e) {
      showToast(`Copy failed: ${e}`);
    }
  };

  const applyStyle = (changed: Partial<StyleState>) => {
    setStyle((s) => {
      const next = { ...s, ...changed };
      saveStyle(next);
      return next;
    });
    if (!selectedId) return;
    hist.commit((d) => {
      const shapes = d.shapes.map((s) => (s.id === selectedId ? restyle(s, changed) : s));
      return shapes.some((s, i) => s !== d.shapes[i]) ? { ...d, shapes } : d;
    });
  };

  const chooseTool = (t: ToolId) => {
    if (t === "crop") {
      setCropDraft(doc.crop ?? fullRect);
      setSelectedId(null);
      fitTo(fullRect);
    } else if (tool === "crop") {
      setCropDraft(null);
      fitPending.current = true;
    }
    setTool(t);
  };

  const applyCrop = () => {
    if (!cropDraft) return;
    const r = roundRect(intersect(cropDraft, imgW, imgH));
    const isFull = r.x === 0 && r.y === 0 && r.width === imgW && r.height === imgH;
    hist.commit((d) => ({ ...d, crop: isFull || r.width < 4 || r.height < 4 ? null : r }));
    setCropDraft(null);
    setTool("select");
    fitPending.current = true;
  };

  const cancelCrop = () => {
    setCropDraft(null);
    setTool("select");
    fitPending.current = true;
  };

  const removeSelected = () => {
    if (!selectedId) return;
    hist.commit((d) => ({ ...d, shapes: d.shapes.filter((s) => s.id !== selectedId) }));
    setSelectedId(null);
  };

  const commitCaption = () => {
    const caption = captionDraft.trim();
    hist.commit((d) => (d.caption === caption ? d : { ...d, caption }));
  };

  // Undo and redo can change the caption under the field.
  useEffect(() => setCaptionDraft(doc.caption), [doc.caption]);

  const nudge = (dx: number, dy: number) => {
    if (!selectedId) return;
    hist.commit((d) => ({ ...d, shapes: d.shapes.map((s) => (s.id === selectedId ? translateShape(s, dx, dy) : s)) }));
  };

  // Re-attached every render so the handlers always see current state.
  useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      if (isTextEntry(e.target)) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (e.key === " ") {
        e.preventDefault();
        setSpaceDown(true);
        return;
      }
      if (mod) {
        const actions: Record<string, () => void> = {
          z: e.shiftKey ? hist.redo : hist.undo,
          y: hist.redo,
          c: () => void copy(),
          s: () => void flush(),
          "0": () => zoom("fit"),
          "1": () => zoom("actual"),
          "=": () => zoom("in"),
          "+": () => zoom("in"),
          "-": () => zoom("out"),
        };
        const action = actions[key];
        if (action) {
          e.preventDefault();
          action();
        }
        return;
      }
      if (e.altKey) return;
      if (e.key === "Escape") return tool === "crop" ? cancelCrop() : setSelectedId(null);
      if (e.key === "Enter" && tool === "crop") return applyCrop();
      if ((e.key === "Delete" || e.key === "Backspace") && selectedId) return removeSelected();
      if (e.key.startsWith("Arrow") && selectedId && tool === "select") {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
        if (d) nudge(d[0], d[1]);
        return;
      }
      const t = TOOLS.find((x) => x.key.toLowerCase() === key);
      if (t) chooseTool(t.id);
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.key === " ") setSpaceDown(false);
    };
    const onBlur = () => setSpaceDown(false);
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", onBlur);
    };
  });

  return (
    <div className="editor">
      <Toolbar
        tool={tool}
        styleKind={styleKindOf(tool, selected)}
        style={style}
        canUndo={hist.canUndo}
        canRedo={hist.canRedo}
        onTool={chooseTool}
        onStyle={applyStyle}
        onUndo={hist.undo}
        onRedo={hist.redo}
        zoomPct={Math.round(view.zoom * 100)}
        onCopy={() => void copy()}
        onLibrary={() => void backToLibrary()}
        onZoom={zoom}
        onCropApply={applyCrop}
        onCropCancel={cancelCrop}
        onCropReset={() => setCropDraft(fullRect)}
      />
      <div className="canvas-area" ref={wrapRef}>
        {image && cap ? (
          <EditorStage
            image={image}
            doc={doc}
            tool={tool}
            style={style}
            view={view}
            size={size}
            spaceDown={spaceDown}
            selectedId={selectedId}
            cropDraft={cropDraft}
            stageRef={stageRef}
            contentRef={contentRef}
            onSelect={setSelectedId}
            onCommit={hist.commit}
            onView={userView}
            onCropDraft={setCropDraft}
          />
        ) : (
          <div className="placeholder">{loadError ?? (path ? "Loading" : "No image selected")}</div>
        )}
        {image && cap && doc.captionOnImage && doc.caption && !cropDraft && (
          <CaptionPreview caption={doc.caption} bounds={bounds} view={view} />
        )}
        {toast && <div className="toast">{toast}</div>}
      </div>
      {cap && (
        <div className="caption-bar">
          <input
            className="caption-input"
            value={captionDraft}
            placeholder="Caption: what this screenshot shows (saved in the file)"
            onChange={(e) => setCaptionDraft(e.target.value)}
            onBlur={commitCaption}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") {
                setCaptionDraft(doc.caption);
                e.currentTarget.blur();
              }
            }}
          />
          <label className="check" title="Draw the caption in a strip under the screenshot when it is saved or copied">
            <input
              type="checkbox"
              checked={doc.captionOnImage}
              onChange={(e) => {
                const on = e.target.checked;
                const caption = captionDraft.trim();
                hist.commit((d) => ({ ...d, caption, captionOnImage: on }));
              }}
            />
            <span>Show under the screenshot</span>
          </label>
        </div>
      )}
      <div className="statusbar">
        <span className="ticket-chip" title="The ticket this screenshot belongs to">
          {cap ? cap.ticket ?? "Inbox" : ""}
        </span>
        {cap && (
          <button className="file-link" title="Show in folder" onClick={() => void api.reveal(cap.path)}>
            {fileName(cap.path)}
          </button>
        )}
        <span className="spacer" />
        {image && (
          <span className="muted">
            {Math.round(bounds.width)} × {Math.round(bounds.height)}
          </span>
        )}
        <span className={`save-state ${saveState}`}>{SAVE_LABEL[saveState]}</span>
      </div>
    </div>
  );
}

/** What the caption strip will look like, drawn under the image at the current zoom. */
function CaptionPreview({ caption, bounds, view }: { caption: string; bounds: Rect; view: View }) {
  const { fontSize, pad, lineHeight } = captionLayout(Math.round(bounds.width));
  const z = view.zoom;
  return (
    <div
      className="caption-preview"
      style={{
        left: view.x + bounds.x * z,
        top: view.y + (bounds.y + bounds.height) * z,
        width: bounds.width * z,
        padding: pad * z,
        fontSize: fontSize * z,
        lineHeight: `${lineHeight * z}px`,
        fontFamily: CAPTION_FONT,
      }}
    >
      {caption}
    </div>
  );
}
