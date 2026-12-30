import React from "react";
import Icon from "./Icon.jsx";

/* Spinner — animated loading indicator built on the loader glyph. */
export default function Spinner({ size = 16, className = "" }) {
  return (
    <Icon
      name="loader"
      size={size}
      className={`ds-spinner${className ? ` ${className}` : ""}`}
    />
  );
}