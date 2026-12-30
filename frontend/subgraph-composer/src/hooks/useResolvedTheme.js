import { useState, useEffect } from "react";

/**
 * Reads the *resolved* color scheme ("light" | "dark") reactively.
 *
 * Unlike useTheme (which owns the preference), this hook observes the
 * applied state: the `data-theme` attribute on <html> (set by useTheme)
 * and the OS `prefers-color-scheme` media query. Use it in components
 * that must configure third-party renderers (Mermaid, ReactFlow) whose
 * theming is not driven by CSS custom properties.
 */
function readResolved() {
  if (typeof document === "undefined") return "light";
  const pinned = document.documentElement.getAttribute("data-theme");
  if (pinned === "light" || pinned === "dark") return pinned;
  if (typeof window !== "undefined" && window.matchMedia) {
    return window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }
  return "light";
}

export function useResolvedTheme() {
  const [resolved, setResolved] = useState(readResolved);

  useEffect(() => {
    const update = () => setResolved(readResolved());

    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    let mq;
    if (window.matchMedia) {
      mq = window.matchMedia("(prefers-color-scheme: dark)");
      if (mq.addEventListener) {
        mq.addEventListener("change", update);
      } else {
        mq.addListener(update);
      }
    }

    return () => {
      observer.disconnect();
      if (mq) {
        if (mq.removeEventListener) {
          mq.removeEventListener("change", update);
        } else {
          mq.removeListener(update);
        }
      }
    };
  }, []);

  return resolved;
}

export default useResolvedTheme;