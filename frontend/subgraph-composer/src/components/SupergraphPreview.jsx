import React from "react";
import "./SchemaEditor.css";
import { IconButton, Icon } from "./ui/index.js";

export default function SupergraphPreview({
  sdl,
  stats,
  errors,
  _schemas,
  subgraphs,
}) {
  const [expandedSections, setExpandedSections] = React.useState({
    preview: true,
    errors: errors?.length > 0,
    stats: true,
  });

  const toggleSection = (section) => {
    setExpandedSections((prev) => ({
      ...prev,
      [section]: !prev[section],
    }));
  };

  const copyToClipboard = async () => {
    if (sdl) {
      await navigator.clipboard.writeText(sdl);
      alert("Supergraph SDL copied to clipboard");
    }
  };

  const downloadSDL = () => {
    if (!sdl) return;

    const element = document.createElement("a");
    element.setAttribute(
      "href",
      `data:text/plain;charset=utf-8,${encodeURIComponent(sdl)}`,
    );
    element.setAttribute("download", "supergraph.graphql");
    element.style.display = "none";
    document.body.appendChild(element);
    element.click();
    document.body.removeChild(element);
  };

  const openInEditor = () => {
    // In a real app, this would open the graphql-editor app with the SDL
    const url = `/graphql-editor?schema=${encodeURIComponent(sdl)}`;
    window.open(url, "_blank", "noopener,noreferrer");
  };

  return (
    <div className="preview-container">
      <div className="preview-header">
        <h3>Supergraph</h3>
        <div className="preview-controls">
          {sdl && (
            <>
              <IconButton
                icon={<Icon name="copy" size={14} />}
                label="Copy SDL"
                size="sm"
                onClick={copyToClipboard}
              />
              <IconButton
                icon={<Icon name="download" size={14} />}
                label="Download SDL"
                size="sm"
                onClick={downloadSDL}
              />
              <IconButton
                icon={<Icon name="external-link" size={14} />}
                label="Open in GraphQL Editor"
                size="sm"
                onClick={openInEditor}
              />
            </>
          )}
        </div>
      </div>

      {sdl ? (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            height: "100%",
            minHeight: 0,
            gap: "var(--spacing-sm)",
            overflow: "hidden",
          }}
        >
          {/* SDL Preview Section */}
          <div
            className="preview-section"
            style={{
              flex: expandedSections.preview ? 3 : "none",
              display: "flex",
              flexDirection: "column",
              minHeight: 0,
            }}
          >
            <div
              className="section-header"
              onClick={() => toggleSection("preview")}
              role="button"
              tabIndex="0"
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  toggleSection("preview");
                }
              }}
            >
              <span className="section-title">
                <span style={{ width: "20px" }}>
                  {expandedSections.preview ? "▼" : "▶"}
                </span>
                SDL Preview
              </span>
            </div>
            {expandedSections.preview && (
              <div
                className="sdl-display"
                style={{ flex: 1, overflow: "auto" }}
              >
                <pre>{sdl}</pre>
              </div>
            )}
          </div>

          {/* Stats Section */}
          {stats && (
            <div
              className="preview-section"
              style={{
                flex: expandedSections.stats ? 2 : "none",
                display: "flex",
                flexDirection: "column",
                minHeight: 0,
              }}
            >
              <div
                className="section-header"
                onClick={() => toggleSection("stats")}
                role="button"
                tabIndex="0"
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    toggleSection("stats");
                  }
                }}
              >
                <span className="section-title">
                  <span style={{ width: "20px" }}>
                    {expandedSections.stats ? "▼" : "▶"}
                  </span>
                  Statistics
                </span>
              </div>
              {expandedSections.stats && (
                <div
                  className="stats-display"
                  style={{ flex: 1, overflow: "auto" }}
                >
                  <div className="stat-item">
                    <span className="stat-label">Types:</span>
                    <span className="stat-value">{stats.totalTypes}</span>
                  </div>
                  <div className="stat-item">
                    <span className="stat-label">Fields:</span>
                    <span className="stat-value">{stats.totalFields}</span>
                  </div>
                  <div className="stat-item">
                    <span className="stat-label">Schemas:</span>
                    <span className="stat-value">{subgraphs.size}</span>
                  </div>
                  {stats.conflicts?.length > 0 && (
                    <>
                      <div className="stat-item warning">
                        <span className="stat-label">Conflicts:</span>
                        <span className="stat-value">
                          {stats.conflicts.length}
                        </span>
                      </div>
                      <div className="conflicts-details">
                        <div className="conflicts-title">
                          Conflicting Types:
                        </div>
                        {stats.conflicts.map((conflict, idx) => (
                          <div key={idx} className="conflict-item">
                            <div className="conflict-type">
                              <strong>{conflict.type}</strong>
                            </div>
                            <div className="conflict-sources">
                              <small>
                                Found in: {conflict.sources.join(", ")}
                              </small>
                            </div>
                            {conflict.fieldCount > 0 && (
                              <div className="conflict-fields">
                                <small>{conflict.fieldCount} field(s)</small>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Errors Section */}
          {errors && errors.length > 0 && (
            <div
              className="preview-section"
              style={{
                flex: expandedSections.errors ? 2 : "none",
                display: "flex",
                flexDirection: "column",
                minHeight: 0,
              }}
            >
              <div
                className="section-header error"
                onClick={() => toggleSection("errors")}
                role="button"
                tabIndex="0"
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    toggleSection("errors");
                  }
                }}
              >
                <span className="section-title">
                  <span style={{ width: "20px" }}>
                    {expandedSections.errors ? "▼" : "▶"}
                  </span>
                  Errors ({errors.length})
                </span>
              </div>
              {expandedSections.errors && (
                <div
                  className="errors-display"
                  style={{ flex: 1, overflow: "auto" }}
                >
                  {errors.map((error, idx) => (
                    <div key={idx} className="error-item">
                      <span className="error-icon">
                        <Icon name="alert-circle" size={13} />
                      </span>
                      <span className="error-text">{error}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="empty-preview">
          <p>No supergraph generated yet</p>
          <p className="hint">
            {subgraphs.size === 0
              ? "Add and generate schemas to see results"
              : "Check for errors in schema generation"}
          </p>
        </div>
      )}
    </div>
  );
}
