import React from "react";
import Icon from "./Icon.jsx";

/* ============================================================
   EmptyState — a centered placeholder for empty panels.

   icon:    icon name (default "box")
   title:   primary message
   hint:    secondary supporting text
   action:  optional ReactNode (e.g. a Button)
   ============================================================ */
export default function EmptyState({
  icon = "box",
  title,
  hint = null,
  action = null,
  className = "",
  ...rest
}) {
  return (
    <div
      className={`ds-empty${className ? ` ${className}` : ""}`}
      {...rest}
    >
      <div className="ds-empty__icon">
        <Icon name={icon} size={22} strokeWidth={1.75} />
      </div>
      {title && <p className="ds-empty__title">{title}</p>}
      {hint && <p className="ds-empty__hint">{hint}</p>}
      {action && <div className="ds-empty__action">{action}</div>}
    </div>
  );
}