import React from "react";

/* ============================================================
   Card — a raised surface container. `padded` adds inner
   spacing; `interactive` adds hover lift for clickable cards.
   ============================================================ */
export default function Card({
  as: Tag = "div",
  padded = false,
  interactive = false,
  className = "",
  children,
  ...rest
}) {
  const classes = [
    "ds-card",
    padded ? "ds-card--padded" : "",
    interactive ? "ds-card--interactive" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <Tag className={classes} {...rest}>
      {children}
    </Tag>
  );
}