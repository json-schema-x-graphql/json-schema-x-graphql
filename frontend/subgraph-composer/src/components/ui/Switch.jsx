import React from "react";

/* ============================================================
   Switch — an accessible toggle. Renders a real checkbox input
   (so form semantics + tests still see input[type=checkbox])
   wrapped in a styled track/thumb.

   checked, onChange(checked), disabled, label (optional,
   renders a text label beside the switch).
   ============================================================ */
export default function Switch({
  checked = false,
  onChange,
  disabled = false,
  label,
  description,
  className = "",
  inputClassName = "",
  ...rest
}) {
  const input = (
    <input
      type="checkbox"
      role="switch"
      className={`ds-switch__input${inputClassName ? ` ${inputClassName}` : ""}`}
      checked={checked}
      disabled={disabled}
      onChange={(e) => onChange && onChange(e.target.checked)}
      aria-label={label && !description ? label : undefined}
      {...rest}
    />
  );

  if (label || description) {
    return (
      <label
        className={`ds-switch-field${disabled ? " is-disabled" : ""}${className ? ` ${className}` : ""}`}
      >
        <span className="ds-switch">{input}<span className="ds-switch__track" aria-hidden="true"><span className="ds-switch__thumb" /></span></span>
        {(label || description) && (
          <span className="ds-switch-field__text">
            {label && <span className="ds-switch-field__label">{label}</span>}
            {description && (
              <span className="ds-switch-field__desc">{description}</span>
            )}
          </span>
        )}
      </label>
    );
  }

  return (
    <span className={`ds-switch${className ? ` ${className}` : ""}`}>
      {input}
      <span className="ds-switch__track" aria-hidden="true">
        <span className="ds-switch__thumb" />
      </span>
    </span>
  );
}