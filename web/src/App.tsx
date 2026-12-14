import { useEffect, useState } from "react";
import Home from "./pages/Home";
import Host from "./pages/Host";
import Play from "./pages/Play";

export function navigate(to: string) {
  history.pushState(null, "", to);
  dispatchEvent(new PopStateEvent("popstate"));
}

export default function App() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const on = () => setPath(location.pathname);
    addEventListener("popstate", on);
    return () => removeEventListener("popstate", on);
  }, []);
  if (path.startsWith("/host")) return <Host />;
  if (path.startsWith("/play")) return <Play />;
  return <Home />;
}
