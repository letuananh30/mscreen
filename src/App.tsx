import { useEffect, useState } from "react";
import { Editor } from "./editor/Editor";
import { Library } from "./library/Library";
import { Overlay } from "./overlay/Overlay";

interface Route {
  name: string;
  params: URLSearchParams;
}

/** Each Tauri window loads index.html with its own hash: #/library, #/editor?path=…, #/overlay?m=0. */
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
    default:
      return <Library />;
  }
}
