import React, { Suspense } from "react";
import "./SchemaEditor.css";
import { formatJsonSchema, validateJsonSchema } from "../lib/converter";
import { normalizeSchemaContent } from "../lib/schemaContent.js";
import { Button, Badge, Icon, Spinner } from "./ui/index.js";

// Lazy load the JSON editor only when needed
const CodeMirrorEditor = React.lazy(() =>
  import("./CodeMirrorEditor").then((mod) => ({ default: mod.default })),
);

export default function SchemaEditor({
  schema,
  onUpdate,
  onGenerate,
  isLoading,
}) {
  const [error, setError] = React.useState(null);

  const handleChange = (newContent) => {
    onUpdate(newContent);
    setError(null);
  };

  const handleFormat = () => {
    try {
      const formatted = formatJsonSchema(normalizeSchemaContent(schema.content));
      onUpdate(formatted);
      setError(null);
    } catch (err) {
      setError(err.message);
    }
  };

  const handleValidate = () => {
    try {
      JSON.parse(normalizeSchemaContent(schema.content));
      const validation = validateJsonSchema(
        JSON.parse(normalizeSchemaContent(schema.content)),
      );

      if (validation.valid) {
        setError(null);
      } else {
        setError(validation.errors.join("; "));
      }
    } catch (err) {
      setError(`Invalid JSON: ${err.message}`);
    }
  };

  // Always delegate to the app-level generate flow: it converts each enabled
  // schema independently, so one invalid schema — even the active one — must
  // not block composing the rest. Failures surface in the generation banner
  // with the schema name and a content snippet (see lib/schemaContent.js).
  const handleGenerate = () => {
    onGenerate();
  };

  return (
    <div className="schema-editor">
      <div className="editor-header">
        <div className="editor-header__title">
          <span className="editor-header__icon">
            <Icon name="file-text" size={15} />
          </span>
          <span className="editor-title" title={schema.name}>
            {schema.name}
          </span>
          <Badge tone="neutral">JSON Schema</Badge>
        </div>
        <div className="editor-header__actions">
          <Button
            size="sm"
            variant="secondary"
            icon={<Icon name="check" size={13} />}
            onClick={handleValidate}
            title="Validate JSON"
          >
            Validate
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={<Icon name="code" size={13} />}
            onClick={handleFormat}
            title="Format with 2-space indentation"
          >
            Format
          </Button>
          <Button
            size="sm"
            variant="primary"
            icon={<Icon name="zap" size={13} />}
            onClick={handleGenerate}
            disabled={isLoading}
            loading={isLoading}
            title="Generate GraphQL subgraph from this schema"
          >
            Generate
          </Button>
        </div>
      </div>

      <div className="editor-body">
        <Suspense
          fallback={
            <div className="editor-loading">
              <Spinner size={18} />
              <span>Loading editor…</span>
            </div>
          }
        >
          <CodeMirrorEditor value={schema.content} onChange={handleChange} />
        </Suspense>
      </div>

      {error && (
        <div className="editor-error" role="alert">
          <Icon name="alert-circle" size={15} className="editor-error__icon" />
          <span className="editor-error__text">{error}</span>
        </div>
      )}
    </div>
  );
}