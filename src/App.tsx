import { lazy, Suspense, useEffect, useState } from "react";
import { Editor } from "./editor/Editor";
import { Library } from "./library/Library";
import { Overlay } from "./overlay/Overlay";
import { Countdown, RecFrame, RecorderBar } from "./recorder/RecorderBar";
import { VideoEditor } from "./video/VideoEditor";

// Excalidraw is large: only the board window loads it.
const Board = lazy(() => import("./board/Board"));

interface Route {
  name: string;
  params: URLSearchParams;
}

/** Each Tauri window loads index.html with its own hash: #/library, #/editor?path=…, #/overlay?m=0,
 *  #/video?path=…, #/board?path=…, #/recorder and #/rec-frame. */
function parseHash(): Route {
  const [name, query] = location.hash.replace(/^#\/?/, "").split("?");
  return { name: name || "library", params: new URLSearchParams(query ?? "") };
}

export function App() {
  const [route, setRoute] = useState(parseHash);

  useEffect(() => {
    const onHash = () => setRoute(parseHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    document.body.dataset.view = route.name;
  }, [route.name]);

  switch (route.name) {
    case "editor":
      return <Editor key={route.params.get("path") ?? ""} initialPath={route.params.get("path")} />;
    case "overlay":
      return <Overlay monitor={Number(route.params.get("m") ?? 0)} />;
    case "video":
      return <VideoEditor key={route.params.get("path") ?? ""} initialPath={route.params.get("path")} />;
    case "board":
      return (
        <Suspense fallback={null}>
          <Board key={route.params.get("path") ?? ""} initialPath={route.params.get("path")} />
        </Suspense>
      );
    case "recorder":
      return <RecorderBar />;
    case "rec-frame":
      return <RecFrame />;
    case "countdown":
      return (
        <Countdown
          seconds={Number(route.params.get("s") ?? 3)}
          microphone={route.params.get("mic") === "1"}
          systemAudio={route.params.get("sys") === "1"}
          ticket={route.params.get("t") || null}
        />
      );
    default:
      return <Library />;
  }
}
