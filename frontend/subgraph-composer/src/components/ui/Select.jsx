import React from "react";
import Icon from "./Icon.jsx";

/* ============================================================
   Select — a styled native <select> with a chevron affordance.
   Keeps native semantics (tests can query by label/role).

   options: Array<{ value, label }> | ReactNode children
   ============================================================ */
const Select = React.forwardRef(function Select(
  { options, children, className = "", size = "md", ...rest },
  ref,
) {
  return (
    <span className={`ds-select ds-select--${size}${className ? ` ${className}` : ""}`}>
      <select ref={ref} className="ds-select__control" {...rest}>
        {options
          ? options.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))
          : children}
      </select>
      <Icon
        name="chevron-down"
        size={14}
        className="ds-select__chevron"
        strokeWidth={2.25}
      />
    </span>
  );
});

export default Select;