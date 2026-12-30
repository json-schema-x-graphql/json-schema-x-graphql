import React from "react";

/* ============================================================
   Tabs — an underline-style tab bar for top-level sections.

   items: Array<{ value, label, icon?, badge? }>
   value, onChange(value)
   ============================================================ */
export default function Tabs({
  items = [],
  value,
  onChange,
  className = "",
  ariaLabel,
  ...rest
}) {
  return (
    <div
      className={`ds-tabs${className ? ` ${className}` : ""}`}
      role="group"
      aria-label={ariaLabel}
      {...rest}
    >
      {items.map((item) => {
        const selected = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            aria-pressed={selected}
            className={`ds-tabs__item${selected ? " is-active" : ""}`}
            onClick={() => onChange && onChange(item.value)}
          >
            {item.icon && <span className="ds-tabs__icon">{item.icon}</span>}
            <span className="ds-tabs__label">{item.label}</span>
            {item.badge != null && (
              <span className="ds-tabs__badge">{item.badge}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}