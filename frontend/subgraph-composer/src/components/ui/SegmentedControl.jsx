import React from "react";

/* ============================================================
   SegmentedControl — a grouped toggle for switching between a
   small number of mutually exclusive views (e.g. Diagram /
   Mermaid, Supergraph / Per-Subgraph).

   options: Array<{ value, label, icon? }>
   value:   controlled selected value
   onChange(value)
   ============================================================ */
export default function SegmentedControl({
  options = [],
  value,
  onChange,
  size = "md",
  className = "",
  ariaLabel,
  ...rest
}) {
  return (
    <div
      className={`ds-segmented ds-segmented--${size}${className ? ` ${className}` : ""}`}
      role="group"
      aria-label={ariaLabel}
      {...rest}
    >
      {options.map((opt) => {
        const selected = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={selected}
            className={`ds-segmented__item${selected ? " is-active" : ""}`}
            onClick={() => onChange && onChange(opt.value)}
            title={opt.title}
          >
            {opt.icon && <span className="ds-segmented__icon">{opt.icon}</span>}
            <span className="ds-segmented__label">{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}