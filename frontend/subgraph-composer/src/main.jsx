import "./otel";
import React from "react";
import ReactDOM from "react-dom/client";

// "Figtree" design system — tokens, base element styles, UI primitives.
import "./styles/tokens.css";
import "./styles/base.css";
import "./components/ui/ui.css";

import App from "./App";

// Apply a persisted theme (light/dark/system) before first paint to avoid
// a flash of the wrong palette.
try {
  const stored = localStorage.getItem("figtree-theme");
  if (stored === "light" || stored === "dark") {
    document.documentElement.setAttribute("data-theme", stored);
  }
} catch {
  /* localStorage unavailable (private mode) — fall back to system scheme */
}

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);