import React from "react";
import {
  exportSchema,
  exportAllSchemas,
  importSchemaFile,
  exportSupergraph,
  inspectSchemaFile,
} from "../lib/fileIO";
import "./FileManager.css";
import { Button, Icon, Badge } from "./ui/index.js";

export default function FileManager({
  schemas,
  supergraphSDL,
  activeSchemaId,
  onImportSchemas,
  isLoading,
}) {
  const [dragActive, setDragActive] = React.useState(false);
  const [importPreview, setImportPreview] = React.useState(null);
  const fileInputRef = React.useRef(null);

  const handleDrag = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(e.type !== "dragleave" && e.type !== "dragend");
  };

  const handleDrop = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);

    const files = e.dataTransfer.files;
    if (files && files.length > 0) {
      await processFile(files[0]);
    }
  };

  const handleFileInput = async (e) => {
    if (e.target.files && e.target.files.length > 0) {
      await processFile(e.target.files[0]);
    }
  };

  const processFile = async (file) => {
    try {
      // First inspect the file
      const inspection = await inspectSchemaFile(file);

      if (inspection.success) {
        setImportPreview(inspection);

        // Then import it
        const result = await importSchemaFile(file);

        if (result.success) {
          if (result.type === "bulk" && result.schemas) {
            onImportSchemas(result.schemas);
          } else if (result.type === "single" && result.schema) {
            onImportSchemas([result.schema]);
          }
          setImportPreview(null);
        }
      }
    } catch (error) {
      console.error("File processing error:", error);
      setImportPreview({
        success: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const handleExportActive = () => {
    if (!activeSchemaId) {
      alert("No schema selected");
      return;
    }

    const schema = schemas.find((s) => s.id === activeSchemaId);
    if (schema) {
      exportSchema(schema);
    }
  };

  const handleExportAll = () => {
    if (schemas.length === 0) {
      alert("No schemas to export");
      return;
    }
    exportAllSchemas(schemas);
  };

  const handleExportSupergraph = () => {
    if (!supergraphSDL) {
      alert("No supergraph to export");
      return;
    }
    exportSupergraph(supergraphSDL);
  };

  return (
    <div className="file-manager">
      <div className="file-section">
        <h4>
          <Icon name="upload" size={14} />
          Import schemas
        </h4>

        <div
          className={`dropzone ${dragActive ? "active" : ""}`}
          onDragEnter={handleDrag}
          onDragLeave={handleDrag}
          onDragOver={handleDrag}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
        >
          <div className="dropzone-content">
            <div className="dropzone-icon">
              <Icon name="folder" size={20} />
            </div>
            <p>Drag JSON schema files here</p>
            <p className="dropzone-hint">or click to browse</p>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json"
            onChange={handleFileInput}
            className="file-input"
          />
        </div>

        {importPreview && (
          <div
            className={`import-preview ${importPreview.success ? "success" : "error"}`}
          >
            {importPreview.success ? (
              <>
                <div className="preview-header">
                  <Icon name="check-circle" size={14} />
                  <span>Ready to import</span>
                </div>
                <div className="preview-details">
                  <p>
                    <strong>File:</strong> {importPreview.filename}
                  </p>
                  <p>
                    <strong>Size:</strong>{" "}
                    {(importPreview.size / 1024).toFixed(2)} KB
                  </p>
                  <p>
                    <strong>Schemas:</strong> {importPreview.count}
                  </p>
                  {importPreview.schemaNames && (
                    <div className="schema-names">
                      {importPreview.schemaNames.map((name, idx) => (
                        <span key={idx} className="schema-name">
                          {name}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="preview-header error">
                  <Icon name="alert-circle" size={14} />
                  <span>Import failed</span>
                </div>
                <p className="error-message">{importPreview.error}</p>
              </>
            )}
          </div>
        )}
      </div>

      <div className="file-section">
        <h4>
          <Icon name="download" size={14} />
          Export schemas
        </h4>

        <div className="export-buttons">
          <Button
            size="sm"
            variant="secondary"
            icon={<Icon name="save" size={13} />}
            onClick={handleExportActive}
            disabled={!activeSchemaId || isLoading}
            title="Export selected schema as JSON"
          >
            Export active
          </Button>

          <Button
            size="sm"
            variant="secondary"
            icon={<Icon name="save" size={13} />}
            onClick={handleExportAll}
            disabled={schemas.length === 0 || isLoading}
            title="Export all schemas as JSON"
          >
            Export all ({schemas.length})
          </Button>

          <Button
            size="sm"
            variant="secondary"
            icon={<Icon name="file-text" size={13} />}
            onClick={handleExportSupergraph}
            disabled={!supergraphSDL || isLoading}
            title="Export composed supergraph as GraphQL"
          >
            Export GraphQL
          </Button>
        </div>
      </div>

      <div className="file-section stats">
        <div className="stat-item">
          <span className="stat-label">Schemas</span>
          <Badge tone="neutral">{schemas.length}/10</Badge>
        </div>
        {supergraphSDL && (
          <div className="stat-item">
            <span className="stat-label">Supergraph</span>
            <Badge tone="brand">
              {(supergraphSDL.length / 1024).toFixed(1)} KB
            </Badge>
          </div>
        )}
      </div>
    </div>
  );
}