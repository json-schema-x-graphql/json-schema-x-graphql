import React from "react";
import Spinner from "./Spinner.jsx";

/* ============================================================
   Button — the primary action primitive.

   variant: "primary" | "secondary" | "tertiary" | "danger"
   size:    "sm" | "md"
   loading: shows a spinner and disables the button
   icon:    optional leading icon node
   ============================================================ */
const Button = React.forwardRef(function Button(
  {
    variant = "secondary",
    size = "md",
    loading = false,
    icon = null,
    className = "",
    children,
    disabled,
    type = "button",
    ...rest
  },
  ref,
) {
  const classes = [
    "ds-btn",
    `ds-btn--${variant}`,
    `ds-btn--${size}`,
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
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? (
        <Spinner size={size === "sm" ? 13 : 15} />
      ) : icon ? (
        <span className="ds-btn__icon">{icon}</span>
      ) : null}
      {children != null && <span className="ds-btn__label">{children}</span>}
    </button>
  );
});

export default Button;