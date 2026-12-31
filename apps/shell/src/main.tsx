import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import DetachedWindowApp from "./DetachedWindowApp";
import { applyAppearance, loadAppearance } from "./appearance";

applyAppearance(loadAppearance());

const searchParams =
  typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
const detachedMode = searchParams?.get("window");

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {(detachedMode === "reader" || detachedMode === "compose") && searchParams ? (
      <DetachedWindowApp mode={detachedMode} params={searchParams} />
    ) : (
      <App />
    )}
  </React.StrictMode>,
);
