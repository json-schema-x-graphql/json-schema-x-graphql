import React, {
  useEffect,
  useRef,
  useImperativeHandle,
  forwardRef,
} from "react";
import { createJSONEditor } from "vanilla-jsoneditor";
import "vanilla-jsoneditor/themes/jse-theme-dark.css";
import "./CodeMirrorEditor.css";

const CodeMirrorEditor = forwardRef(function CodeMirrorEditor(
  { value, onChange },
  ref,
) {
  const containerRef = useRef(null);
  const editorRef = useRef(null);

  useEffect(() => {
    if (!containerRef.current) return;

    // createJSONEditor is the supported v3 API (the `new JSONEditor(...)`
    // constructor is deprecated and logs a warning).
    editorRef.current = createJSONEditor({
      target: containerRef.current,
      props: {
        content: { text: value || "" },
        onChange: (updatedContent) => {
          if (onChange) {
            const text =
              "text" in updatedContent
                ? updatedContent.text
                : JSON.stringify(updatedContent.json, null, 2);
            onChange(text);
          }
        },
      },
    });

    return () => {
      if (editorRef.current) {
        editorRef.current.destroy();
        editorRef.current = null;
      }
    };
  }, []); // Run once on mount

  // Sync value from props to editor
  useEffect(() => {
    if (editorRef.current) {
      const currentContent = editorRef.current.get();
      const currentText =
        "text" in currentContent
          ? currentContent.text
          : JSON.stringify(currentContent.json, null, 2);

      if (currentText !== value) {
        editorRef.current.updateProps({
          content: { text: value || "" },
        });
      }
    }
  }, [value]);

  useImperativeHandle(ref, () => ({
    getValue: () => {
      if (!editorRef.current) return value;
      const content = editorRef.current.get();
      return "text" in content
        ? content.text
        : JSON.stringify(content.json, null, 2);
    },
    setValue: (v) => {
      const text = typeof v === "string" ? v : JSON.stringify(v, null, 2);
      if (editorRef.current) {
        editorRef.current.updateProps({ content: { text } });
      }
      if (onChange) onChange(text);
    },
    focus: () => {
      if (editorRef.current) {
        editorRef.current.focus();
      }
    },
  }));

  // The wrapper carries `jse-theme-dark` (base variable definitions from
  // vanilla-jsoneditor) plus `ds-json-editor`, whose stylesheet overrides
  // every --jse-* variable with Figtree design tokens so the editor
  // follows the active app theme.
  return (
    <div className="jse-theme-dark ds-json-editor" ref={containerRef} />
  );
});

export default CodeMirrorEditor;
