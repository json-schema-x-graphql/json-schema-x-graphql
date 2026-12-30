import React, { useEffect, useRef } from "react";
import IconButton from "./IconButton.jsx";
import Icon from "./Icon.jsx";

/* ============================================================
   Modal — an accessible dialog with a scrim. Closes on Escape
   and on scrim click. Traps initial focus and restores it on
   close. `title` renders a header with a close button.
   ============================================================ */
export default function Modal({
  open,
  onClose,
  title,
  children,
  footer = null,
  width = "md",
  className = "",
  ...rest
}) {
  const panelRef = useRef(null);
  const previouslyFocused = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    previouslyFocused.current = document.activeElement;

    const handleKey = (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose && onClose();
      }
    };
    document.addEventListener("keydown", handleKey);

    // Move focus into the panel
    const panel = panelRef.current;
    const focusable = panel &&
      panel.querySelector(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      );
    if (focusable) focusable.focus();

    return () => {
      document.removeEventListener("keydown", handleKey);
      if (
        previouslyFocused.current &&
        typeof previouslyFocused.current.focus === "function"
      ) {
        previouslyFocused.current.focus();
      }
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="ds-modal-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && onClose) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === "string" ? title : undefined}
        className={`ds-modal ds-modal--${width}${className ? ` ${className}` : ""}`}
        {...rest}
      >
        {title != null && (
          <div className="ds-modal__header">
            <h2 className="ds-modal__title">{title}</h2>
            <IconButton
              icon={<Icon name="x" size={16} />}
              label="Close"
              size="sm"
              onClick={onClose}
            />
          </div>
        )}
        <div className="ds-modal__body">{children}</div>
        {footer && <div className="ds-modal__footer">{footer}</div>}
      </div>
    </div>
  );
}