import React from "react";
import { getTemplateNames, getTemplate } from "../lib/templates";
import "./SchemaManager.css";
import {
  Button,
  IconButton,
  Badge,
  Switch,
  Icon,
  EmptyState,
} from "./ui/index.js";

export default function SchemaManager({
  schemas,
  activeSchemaId,
  onSelect,
  onAdd,
  onRemove,
  onRename,
  isLoading,
  onClear,
  onAddWithTemplate,
  onToggleSchema,
}) {
  const [renamingId, setRenamingId] = React.useState(null);
  const [renamingValue, setRenamingValue] = React.useState("");
  const [showTemplates, setShowTemplates] = React.useState(false);

  const handleRenameStart = (schema) => {
    setRenamingId(schema.id);
    setRenamingValue(schema.name);
  };

  const handleRenameSave = () => {
    if (renamingValue.trim()) {
      onRename(renamingId, renamingValue.trim());
    }
    setRenamingId(null);
  };

  const handleSelectTemplate = (templateKey) => {
    const template = getTemplate(templateKey);
    if (onAddWithTemplate) {
      onAddWithTemplate(template);
    }
    setShowTemplates(false);
  };

  const atCapacity = schemas.length >= 10;

  return (
    <div className="schema-manager">
      <div className="manager-header">
        <div className="manager-header__title">
          <h3>Schemas</h3>
          <Badge tone={atCapacity ? "warning" : "neutral"}>
            {schemas.length}/10
          </Badge>
        </div>
        <div className="manager-header__actions">
          <Button
            size="sm"
            variant="secondary"
            icon={<Icon name="layers" size={13} />}
            onClick={() => setShowTemplates(!showTemplates)}
            disabled={atCapacity || isLoading}
            title="Use a template to add a schema"
          >
            Template
          </Button>
          <Button
            size="sm"
            variant="primary"
            icon={<Icon name="plus" size={13} />}
            onClick={onAdd}
            disabled={atCapacity || isLoading}
            title="Add blank schema"
          >
            Add
          </Button>
        </div>
      </div>

      {showTemplates && (
        <div className="templates-panel">
          <div className="templates-header">
            <h4>Select a template</h4>
            <IconButton
              icon={<Icon name="x" size={14} />}
              label="Close templates"
              size="sm"
              onClick={() => setShowTemplates(false)}
            />
          </div>
          <div className="templates-grid">
            {getTemplateNames().map((template) => (
              <button
                key={template.key}
                onClick={() => handleSelectTemplate(template.key)}
                className="template-card"
                disabled={atCapacity}
              >
                <span className="template-card__icon">
                  <Icon name="file-text" size={15} />
                </span>
                <span className="template-card__body">
                  <span className="template-name">{template.name}</span>
                  <span className="template-description">
                    {template.description}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="schemas-list">
        {schemas.length === 0 ? (
          <EmptyState
            icon="layers"
            title="No schemas yet"
            hint="Click Add to create one, or start from a template."
          />
        ) : (
          schemas.map((schema) => (
            <div
              key={schema.id}
              className={`schema-item ${activeSchemaId === schema.id ? "active" : ""}`}
              onClick={() => onSelect(schema.id)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelect(schema.id);
                }
              }}
            >
              <span className="schema-item-content">
                <Switch
                  checked={schema.enabled ?? true}
                  onChange={() => onToggleSchema(schema.id)}
                  inputClassName="schema-toggle"
                />
                <span className="schema-item__info">
                  {renamingId === schema.id ? (
                    <input
                      autoFocus
                      type="text"
                      value={renamingValue}
                      onChange={(e) => setRenamingValue(e.target.value)}
                      onBlur={handleRenameSave}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleRenameSave();
                        if (e.key === "Escape") setRenamingId(null);
                      }}
                      className="schema-name-input"
                      onClick={(e) => e.stopPropagation()}
                    />
                  ) : (
                    <span className="schema-name" title={schema.name}>
                      {schema.name}
                    </span>
                  )}
                  {schema.lastModified && (
                    <span className="schema-time">
                      {new Date(schema.lastModified).toLocaleTimeString(
                        "en-US",
                        {
                          hour: "2-digit",
                          minute: "2-digit",
                        },
                      )}
                    </span>
                  )}
                </span>
              </span>

              <span className="schema-actions">
                <IconButton
                  icon={<Icon name="edit" size={13} />}
                  label="Rename"
                  size="sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleRenameStart(schema);
                  }}
                />
                <IconButton
                  icon={<Icon name="trash" size={13} />}
                  label="Delete"
                  size="sm"
                  variant="danger"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemove(schema.id);
                  }}
                />
              </span>
            </div>
          ))
        )}
      </div>

      {schemas.length > 0 && (
        <div className="manager-footer">
          <Button
            size="sm"
            variant="tertiary"
            icon={<Icon name="trash" size={13} />}
            onClick={onClear}
          >
            Clear all
          </Button>
        </div>
      )}
    </div>
  );
}