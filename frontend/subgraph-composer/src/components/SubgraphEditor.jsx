import React from "react";
import "./SchemaEditor.css";
import "./SubgraphEditor.css";
import { validateSchemaSDL } from "../lib/federation-validator";
import { otelTracer } from "../otel";
import { Button, Badge, Icon, EmptyState } from "./ui/index.js";

export default function SubgraphEditor({
  subgraph: _subgraph,
  onUpdate: _onUpdate,
  isLoading: _isLoading,
  sdl,
  stats,
  errors: _errors,
  schemas: _schemas,
  subgraphCount,
}) {
  const [error, setError] = React.useState(null);
  const [validMsg, setValidMsg] = React.useState(null);

  const handleValidate = () => {
    otelTracer.startActiveSpan("validateSDL", (span) => {
      try {
        const sdlToCheck = sdl;
        if (!sdlToCheck || !sdlToCheck.trim()) {
          setError("No SDL to validate. Click Generate first.");
          setValidMsg(null);
          span.setStatus({ code: 2, message: "empty SDL" });
          return;
        }
        const result = validateSchemaSDL(sdlToCheck);
        span.setAttribute("sdl.valid", result.valid);
        span.setAttribute("sdl.errorCount", result.errors.length);
        span.setAttribute("sdl.typeCount", result.typeCount ?? 0);
        if (result.valid) {
          setError(null);
          setValidMsg(`SDL valid — ${result.typeCount ?? 0} type(s) found`);
          span.setStatus({ code: 1 });
        } else {
          setValidMsg(null);
          setError(`SDL errors: ${result.errors.join("; ")}`);
          span.setStatus({ code: 2, message: result.errors[0] });
        }
      } finally {
        span.end();
      }
    });
  };

  const hasConflicts = stats?.conflicts?.length > 0;

  return (
    <div className="subgraph-preview">
      {/* ---------- SDL Preview ---------- */}
      <section className="preview-section">
        <header className="section-header">
          <span className="section-title">
            <Icon name="code" size={14} />
            SDL Preview
            {sdl && (
              <Badge tone="neutral">
                {(sdl.length / 1024).toFixed(1)} KB
              </Badge>
            )}
          </span>
          <Button
            size="sm"
            variant="secondary"
            icon={<Icon name="check" size={13} />}
            onClick={handleValidate}
            title="Validate composed GraphQL SDL"
          >
            Validate
          </Button>
        </header>

        {error && (
          <div className="editor-error" role="alert">
            <Icon name="alert-circle" size={15} className="editor-error__icon" />
            <span className="editor-error__text">{error}</span>
          </div>
        )}

        {validMsg && !error && (
          <div className="editor-success">
            <Icon name="check-circle" size={15} />
            <span>{validMsg}</span>
          </div>
        )}

        <div className="sdl-display">
          {sdl ? (
            <pre>{sdl}</pre>
          ) : (
            <EmptyState
              icon="zap"
              title="No SDL yet"
              hint="Generate a subgraph to see the composed GraphQL here."
            />
          )}
        </div>
      </section>

      {/* ---------- Statistics ---------- */}
      <section className="preview-section">
        <header className="section-header">
          <span className="section-title">
            <Icon name="sliders" size={14} />
            Statistics
          </span>
          {hasConflicts && (
            <Badge tone="warning">
              <Icon name="alert-triangle" size={11} />
              {stats.conflicts.length} conflict
              {stats.conflicts.length === 1 ? "" : "s"}
            </Badge>
          )}
        </header>

        <div className="stats-display">
          {stats ? (
            <>
              <div className="stats-grid">
                <div className="stat-item">
                  <span className="stat-label">Types</span>
                  <span className="stat-value">{stats.totalTypes}</span>
                </div>
                <div className="stat-item">
                  <span className="stat-label">Fields</span>
                  <span className="stat-value">{stats.totalFields}</span>
                </div>
                <div className="stat-item">
                  <span className="stat-label">Subgraphs</span>
                  <span className="stat-value">{subgraphCount ?? 0}</span>
                </div>
              </div>

              {hasConflicts && (
                <div className="conflicts-details">
                  <div className="conflicts-title">
                    <Icon name="alert-triangle" size={13} />
                    Conflicting types
                  </div>
                  {stats.conflicts.map((conflict, idx) => (
                    <div key={idx} className="conflict-item">
                      <div className="conflict-type">{conflict.type}</div>
                      <div className="conflict-sources">
                        Found in: {conflict.sources.join(", ")}
                      </div>
                      {conflict.fieldCount > 0 && (
                        <div className="conflict-fields">
                          {conflict.fieldCount} field
                          {conflict.fieldCount === 1 ? "" : "s"}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <span className="stats-empty">No statistics available</span>
          )}
        </div>
      </section>
    </div>
  );
}