import React from "react";

/* ============================================================
   TextInput — a styled text input. `leading`/`trailing` nodes
   can be rendered inside the field (icons, prefixes).
   ============================================================ */
const TextInput = React.forwardRef(function TextInput(
  { leading = null, trailing = null, className = "", size = "md", ...rest },
  ref,
) {
  const input = (
    <input ref={ref} className="ds-input__control" size={undefined} {...rest} />
  );

  if (leading || trailing) {
    return (
      <span className={`ds-input ds-input--${size}${className ? ` ${className}` : ""}`}>
        {leading && <span className="ds-input__leading">{leading}</span>}
        {input}
        {trailing && <span className="ds-input__trailing">{trailing}</span>}
      </span>
    );
  }

  return (
    <span className={`ds-input ds-input--${size}${className ? ` ${className}` : ""}`}>
      {input}
    </span>
  );
});

export default TextInput;