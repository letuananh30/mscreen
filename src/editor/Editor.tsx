import { getCurrentWindow } from "@tauri-apps/api/window";
import { ClipboardPaste, Copy, CopyPlus, Image as ImageIcon, Scissors, SquareDashedMousePointer, Trash2 } from "lucide-react";
import type Konva from "konva";
import { useEffect, useRef, useState } from "react";
import { api, isTauri, type Renamed } from "../lib/api";
import { isTextEntry } from "../lib/dom";
import { useNotices } from "../lib/notices";
import { ProblemNotice, reasonOf, useProblem } from "../lib/Problem";
import { useRevealWhen } from "../lib/reveal";
import { ContextMenu, type MenuEntry } from "../library/ContextMenu";
import type { LoadedCapture, Rect, Shape, ToolId } from "../types";
import { copiesOf, PASTE_STEP, storeAnnotations, storedAnnotations } from "./annotationClipboard";
import { EditorStage, zoomAround, type DocState, type View } from "./EditorStage";
import { CAPTION_FONT, canvasToPng, captionLayout, renderLayer, withCaption } from "./exportPng";
import { intersect, roundRect, translateShape } from "./geometry";
import { useHistory } from "./history";
import { loadStyle, restyle, saveStyle, type StyleState } from "./style";
import { TOOLS, Toolbar, type ToolStyleKind } from "./Toolbar";
import "./editor.css";

type SaveState = "saved" | "dirty" | "saving" | "error";

const SAVE_RETRY_MS = 3000;
const SAVE_FAILED = "Could not save your changes";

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
    case "pixelate":
      return "pixelate";
    case "redact":
      return "redact";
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
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  /** The right-click menu, at a point in the window. */
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  /** Pastes since the last copy: each one lands a step further, so copies never hide each other. */
  const pasteCount = useRef(0);
  const [view, setView] = useState<View>({ zoom: 1, x: 0, y: 0 });
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [cropDraft, setCropDraft] = useState<Rect | null>(null);
  const [spaceDown, setSpaceDown] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [toast, setToast] = useState<string | null>(null);
  const { problem, setProblem, fail } = useProblem();
  /** The caption as typed: autosaved like any edit, and one undo step when the field loses focus. */
  const [captionDraft, setCaptionDraft] = useState("");
  const captionCancelled = useRef(false);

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
  const saveError = useRef("");
  const toastTimer = useRef<number | undefined>(undefined);

  const imgW = image?.naturalWidth ?? 0;
  const imgH = image?.naturalHeight ?? 0;
  const fullRect: Rect = { x: 0, y: 0, width: imgW, height: imgH };
  const bounds = doc.crop ?? fullRect;
  const selectedShapes = doc.shapes.filter((s) => selectedIds.includes(s.id));
  // The style bar follows the selection when everything in it takes the same kind of style.
  const styleTarget =
    selectedShapes.length > 0 && selectedShapes.every((s) => styleKindOf("select", s) === styleKindOf("select", selectedShapes[0]))
      ? selectedShapes[0]
      : undefined;
  // A picked pixelate box shows its own size and look: a box drawn as blocks must not read as smooth.
  const toolbarStyle: StyleState =
    styleTarget?.type === "pixelate"
      ? { ...style, pixelSize: styleTarget.pixelSize, blur: styleTarget.blur ?? "blocks" }
      : styleTarget?.type === "redact"
        ? { ...style, redact: styleTarget.fill }
        : style;
  /** Annotations picked with the Select tool, which Ctrl+C, Ctrl+X, Ctrl+D and the menu act on. */
  const picked = tool === "select" ? selectedShapes : [];

  // Save and export run from timers and event listeners, so they read the latest state through this ref.
  const latest = useRef({ cap, doc, bounds, caption: captionDraft.trim() });
  latest.current = { cap, doc, bounds, caption: captionDraft.trim() };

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
    const { doc: d, bounds: b, caption } = latest.current;
    const canvas = renderLayer(stage, layer, roundRect(b));
    return canvasToPng(d.captionOnImage ? withCaption(canvas, caption) : canvas);
  };

  const doSave = () => {
    saveChain.current = saveChain.current.then(async () => {
      const { cap: c, doc: d, caption } = latest.current;
      if (!dirty.current || !c) return;
      dirty.current = false;
      setSaveState("saving");
      try {
        const png = await exportCurrent();
        const doc = { ...c.doc, shapes: d.shapes, crop: d.crop, caption, captionOnImage: d.captionOnImage };
        await api.saveCapture(c.path, doc, png);
        if (saveFailing.current) setProblem((p) => (p?.title === SAVE_FAILED ? null : p));
        saveFailing.current = false;
        setSaveState(dirty.current ? "dirty" : "saved");
      } catch (e) {
        dirty.current = true;
        setSaveState("error");
        saveError.current = reasonOf(e);
        // Shown once per failing streak and kept until closed; the status bar keeps saying it after that.
        if (!saveFailing.current) {
          setProblem({
            title: SAVE_FAILED,
            detail: saveError.current,
            next: "mscreen keeps trying every few seconds. Keep this window open until the status says Saved.",
            retry: () => void flush(),
          });
        }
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

  const scheduleSave = () => {
    dirty.current = true;
    setSaveState("dirty");
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(doSave, 600);
  };

  /**
   * Saves before the editor lets go of this capture; true when everything is saved. Otherwise the work
   * stays open with a problem that offers to try again or to `leave` without the unsaved changes.
   */
  const saveBeforeLeaving = async (again: () => void, discardLabel: string, leave: () => void) => {
    await flush();
    // An edit made while that save ran is still unsaved.
    if (dirty.current && !saveFailing.current) await flush();
    if (!dirty.current) return true;
    setProblem({
      title: SAVE_FAILED,
      detail: saveError.current,
      retry: again,
      other: {
        label: discardLabel,
        run: () => {
          window.clearTimeout(saveTimer.current);
          dirty.current = false;
          saveFailing.current = false;
          leave();
        },
      },
    });
    return false;
  };

  // Load (or switch to) a capture.
  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    setLoadError(null);
    void (async () => {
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
        setSelectedIds([]);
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
    scheduleSave();
  });

  // The backend asks an open editor to switch images instead of opening a second window.
  const openRef = useRef(async (_p: string) => {});
  openRef.current = async (p: string) => {
    if (await saveBeforeLeaving(() => void openRef.current(p), "Open without saving", () => setPath(p))) setPath(p);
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

  const closeUnsaved = () => {
    if (isTauri) void getCurrentWindow().destroy();
  };

  // Saves, brings the library forward and closes the editor (closing saves again, a no-op once clean).
  const backToLibrary = async () => {
    const leave = async () => {
      await api.showLibrary();
      if (isTauri) await getCurrentWindow().close();
    };
    const discard = () => void api.showLibrary().then(closeUnsaved);
    if (await saveBeforeLeaving(() => void backToLibrary(), "Close without saving", discard)) await leave();
  };

  const leaveRef = useRef(saveBeforeLeaving);
  leaveRef.current = saveBeforeLeaving;
  useEffect(() => {
    if (!isTauri) return;
    let unlisten: (() => void) | undefined;
    let gone = false;
    const again = () => void getCurrentWindow().close();
    void getCurrentWindow()
      .onCloseRequested(async (event) => {
        if (!(await leaveRef.current(again, "Close without saving", closeUnsaved))) event.preventDefault();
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

  /** A typed percent, around the middle of the window; zoomAround keeps it within its limits. */
  const zoomTo = (pct: number) => {
    userView((v) => zoomAround(v, size.width / 2, size.height / 2, pct / 100 / v.zoom));
  };

  const copy = async () => {
    try {
      const png = await exportCurrent();
      await api.copyPng(png);
      showToast("Copied to clipboard");
      void flush();
    } catch (e) {
      fail("Copy", () => void copy())(e);
    }
  };

  const applyStyle = (changed: Partial<StyleState>) => {
    setStyle((s) => {
      const next = { ...s, ...changed };
      saveStyle(next);
      return next;
    });
    if (selectedIds.length === 0) return;
    const ids = new Set(selectedIds);
    hist.commit((d) => {
      const shapes = d.shapes.map((s) => (ids.has(s.id) ? restyle(s, changed) : s));
      return shapes.some((s, i) => s !== d.shapes[i]) ? { ...d, shapes } : d;
    });
  };

  const chooseTool = (t: ToolId) => {
    if (t === "crop") {
      setCropDraft(doc.crop ?? fullRect);
      setSelectedIds([]);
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
    if (selectedIds.length === 0) return;
    const ids = new Set(selectedIds);
    hist.commit((d) => ({ ...d, shapes: d.shapes.filter((s) => !ids.has(s.id)) }));
    setSelectedIds([]);
  };

  const annotations = (n: number) => (n === 1 ? "1 annotation" : `${n} annotations`);

  const copyAnnotations = () => {
    if (picked.length === 0) return;
    storeAnnotations(picked);
    pasteCount.current = 0;
    showToast(`Copied ${annotations(picked.length)}: Ctrl+V pastes them here or on another screenshot`);
  };

  const cutAnnotations = () => {
    if (picked.length === 0) return;
    storeAnnotations(picked);
    // The cut ones are gone, so the first paste goes back exactly where they were.
    pasteCount.current = -1;
    removeSelected();
  };

  /** Adds copies, selected and ready to move with the Select tool. */
  const insertCopies = (source: Shape[], offset: number) => {
    const copies = copiesOf(source, offset, bounds, doc.shapes);
    if (copies.length === 0) return;
    hist.commit((d) => ({ ...d, shapes: [...d.shapes, ...copies] }));
    if (tool !== "select") chooseTool("select");
    setSelectedIds(copies.map((c) => c.id));
  };

  const pasteAnnotations = () => {
    const source = storedAnnotations();
    if (source.length === 0) {
      showToast("Nothing to paste yet: select annotations and press Ctrl+C");
      return;
    }
    pasteCount.current += 1;
    insertCopies(source, PASTE_STEP * pasteCount.current);
  };

  const duplicateAnnotations = () => insertCopies(picked, PASTE_STEP);

  const selectAll = () => {
    if (doc.shapes.length === 0) return;
    if (tool !== "select") chooseTool("select");
    setSelectedIds(doc.shapes.map((s) => s.id));
  };

  /** A right-click on an annotation picks it (with any tool) unless it is already part of the selection. */
  const openMenu = (x: number, y: number, hitId: string | null) => {
    if (hitId) {
      if (!selectedIds.includes(hitId) || tool !== "select") setSelectedIds([hitId]);
      if (tool !== "select") chooseTool("select");
    }
    setMenu({ x, y });
  };

  const menuEntries = (): MenuEntry[] => {
    const n = picked.length;
    const forSelection: MenuEntry[] =
      n === 0
        ? []
        : [
            { label: n === 1 ? "Copy" : `Copy ${n} annotations`, icon: Copy, hint: "Ctrl+C", onSelect: copyAnnotations },
            { label: n === 1 ? "Cut" : `Cut ${n} annotations`, icon: Scissors, hint: "Ctrl+X", onSelect: cutAnnotations },
            { label: "Duplicate", icon: CopyPlus, hint: "Ctrl+D", onSelect: duplicateAnnotations },
          ];
    return [
      ...forSelection,
      {
        label: "Paste",
        icon: ClipboardPaste,
        hint: "Ctrl+V",
        disabled: storedAnnotations().length === 0,
        onSelect: pasteAnnotations,
      },
      {
        label: "Select all",
        icon: SquareDashedMousePointer,
        hint: "Ctrl+A",
        disabled: doc.shapes.length === 0,
        onSelect: selectAll,
      },
      ...(n > 0
        ? (["separator", { label: n === 1 ? "Delete" : `Delete ${n} annotations`, icon: Trash2, hint: "Del", danger: true, onSelect: removeSelected }] as MenuEntry[])
        : []),
      "separator",
      { label: "Copy screenshot", icon: ImageIcon, hint: n === 0 ? "Ctrl+C" : undefined, onSelect: () => void copy() },
    ];
  };

  const commitCaption = () => {
    if (captionCancelled.current) {
      captionCancelled.current = false;
      return;
    }
    const caption = captionDraft.trim();
    hist.commit((d) => (d.caption === caption ? d : { ...d, caption }));
  };

  // Esc puts back the caption as it was before this edit; the typing was already autosaved, so save again.
  const cancelCaption = () => {
    captionCancelled.current = true;
    if (captionDraft === doc.caption) return;
    setCaptionDraft(doc.caption);
    scheduleSave();
  };

  // Undo and redo can change the caption under the field.
  useEffect(() => setCaptionDraft(doc.caption), [doc.caption]);

  const nudge = (dx: number, dy: number) => {
    if (selectedIds.length === 0) return;
    const ids = new Set(selectedIds);
    hist.commit((d) => ({ ...d, shapes: d.shapes.map((s) => (ids.has(s.id) ? translateShape(s, dx, dy) : s)) }));
  };

  // Re-attached every render so the handlers always see current state.
  useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && key === "s") {
        e.preventDefault();
        void flush();
        return;
      }
      if (isTextEntry(e.target) || menu) return;
      if (e.key === "Escape" && problem) return setProblem(null);
      if (e.key === " ") {
        e.preventDefault();
        setSpaceDown(true);
        return;
      }
      if (mod) {
        const actions: Record<string, () => void> = {
          z: e.shiftKey ? hist.redo : hist.undo,
          y: hist.redo,
          // With annotations picked, Ctrl+C copies them; otherwise it copies the screenshot, as always.
          c: () => (picked.length > 0 ? copyAnnotations() : void copy()),
          x: cutAnnotations,
          v: pasteAnnotations,
          d: duplicateAnnotations,
          a: selectAll,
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
      if (e.key === "Escape") return tool === "crop" ? cancelCrop() : setSelectedIds([]);
      if (e.key === "Enter" && tool === "crop") return applyCrop();
      if ((e.key === "Delete" || e.key === "Backspace") && selectedIds.length > 0) return removeSelected();
      if (e.key.startsWith("Arrow") && selectedIds.length > 0 && tool === "select") {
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
        styleKind={styleKindOf(tool, styleTarget)}
        style={toolbarStyle}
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
        onZoomTo={zoomTo}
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
            selectedIds={selectedIds}
            cropDraft={cropDraft}
            stageRef={stageRef}
            contentRef={contentRef}
            onSelect={setSelectedIds}
            onMenu={openMenu}
            onCommit={hist.commit}
            onView={userView}
            onCropDraft={setCropDraft}
          />
        ) : (
          <div className="placeholder">{loadError ?? (path ? "Loading" : "No image selected")}</div>
        )}
        {image && cap && doc.captionOnImage && captionDraft.trim() && !cropDraft && (
          <CaptionPreview caption={captionDraft.trim()} bounds={bounds} view={view} />
        )}
        <div className="notices">
          {problem && <ProblemNotice problem={problem} onClose={() => setProblem(null)} />}
          {toast && (
            <div className="toast" role="status">
              {toast}
            </div>
          )}
        </div>
      </div>
      {cap && (
        <div className="caption-bar">
          <input
            type="text"
            className="caption-input"
            value={captionDraft}
            placeholder="Caption: what this screenshot shows (saved in the file)"
            title="Enter keeps the caption, Esc puts back what was there"
            onChange={(e) => {
              setCaptionDraft(e.target.value);
              scheduleSave();
            }}
            onBlur={commitCaption}
            onKeyDown={(e) => {
              // An IME (Vietnamese Telex, for one) takes Enter and Esc to finish a word; they are not ours then.
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") {
                cancelCaption();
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
      {menu && <ContextMenu x={menu.x} y={menu.y} entries={menuEntries()} onClose={() => setMenu(null)} />}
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
        {picked.length > 0 && (
          <span className="muted selection-hint">
            {annotations(picked.length)} selected · drag to move · Del deletes · Ctrl+C copies · right-click for more
          </span>
        )}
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
