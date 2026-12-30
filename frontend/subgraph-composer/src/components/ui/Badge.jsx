import React from "react";

/* ============================================================
   Badge — a small status/label chip.

   tone: "neutral" | "brand" | "success" | "warning" | "danger" | "info"
   ============================================================ */
export default function Badge({
  tone = "neutral",
  className = "",
  children,
  ...rest
}) {
  return (
    <span
      className={`ds-badge ds-badge--${tone}${className ? ` ${className}` : ""}`}
      {...rest}
    >
      {children}
    </span>
  );
}