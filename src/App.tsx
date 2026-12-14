import { useEffect, useState } from "react";
import { Editor } from "./editor/Editor";
import { Library } from "./library/Library";
import { Overlay } from "./overlay/Overlay";
import { QuickPanel } from "./quick/QuickPanel";
import { Countdown, RecClicks, RecFrame, RecorderBar } from "./recorder/RecorderBar";
import { VideoEditor } from "./video/VideoEditor";

interface Route {
  name: string;
  params: URLSearchParams;
}

/** Each Tauri window loads index.html with its own hash: #/library, #/editor?path=…, #/overlay,
 *  #/video?path=…, #/recorder, #/rec-frame and #/quick. */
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
      return <Overlay />;
    case "video":
      return <VideoEditor key={route.params.get("path") ?? ""} initialPath={route.params.get("path")} />;
    case "recorder":
      return <RecorderBar />;
    case "rec-frame":
      return <RecFrame />;
    case "rec-clicks":
      return <RecClicks />;
    case "quick":
      return <QuickPanel />;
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
