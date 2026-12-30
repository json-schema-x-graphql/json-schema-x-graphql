import React from "react";
import Spinner from "./Spinner.jsx";

/* ============================================================
   IconButton — a square, icon-only button. Provides an
   accessible label via the required `label` prop (tooltip +
   aria-label).

   variant: "default" | "primary" | "danger"
   size:    "sm" | "md"
   ============================================================ */
const IconButton = React.forwardRef(function IconButton(
  {
    icon,
    label,
    variant = "default",
    size = "md",
    loading = false,
    className = "",
    disabled,
    type = "button",
    ...rest
  },
  ref,
) {
  const classes = [
    "ds-icon-btn",
    `ds-icon-btn--${variant}`,
    `ds-icon-btn--${size}`,
    loading ? "is-loading" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <button
      ref={ref}
      type={type}
      className={classes}
      disabled={disabled || loading}
      aria-label={label}
      title={label}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <Spinner size={size === "sm" ? 13 : 15} /> : icon}
    </button>
  );
});

export default IconButton;