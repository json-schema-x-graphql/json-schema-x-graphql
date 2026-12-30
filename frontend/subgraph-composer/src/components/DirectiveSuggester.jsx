/**
 * DirectiveSuggester.jsx
 *
 * UI component for previewing and managing federation directive suggestions
 * Shows before/after comparisons, allows individual selection and bulk operations
 */

import React, { useState, useMemo } from "react";
import "./DirectiveSuggester.css";
import {
  Button,
  IconButton,
  Badge,
  Select,
  EmptyState,
  Icon,
} from "./ui/index.js";

const SEVERITY_TONE = {
  error: "danger",
  warning: "warning",
  info: "info",
};

export function DirectiveSuggester({
  suggestions = [],
  supergraphSdl = "",
  onApplyDirectives = () => {},
  onDismissSuggestion = () => {},
  isLoading = false,
}) {
  const [expandedIndex, setExpandedIndex] = useState(null);
  const [selectedSuggestions, setSelectedSuggestions] = useState(
    new Set(suggestions.map((_, i) => i)),
  );
  const [filterType, setFilterType] = useState("all");
  const [filterSeverity, setFilterSeverity] = useState("all");
  const [copied, setCopied] = useState(false);

  // Filter suggestions
  const filteredSuggestions = useMemo(() => {
    return suggestions.filter((s, _i) => {
      if (filterType !== "all" && s.type !== filterType) return false;
      if (filterSeverity !== "all" && s.severity !== filterSeverity)
        return false;
      return true;
    });
  }, [suggestions, filterType, filterSeverity]);

  // Calculate preview SDL
  const previewSdl = useMemo(() => {
    let preview = supergraphSdl;
    const selected = Array.from(selectedSuggestions)
      .filter((i) => suggestions[i])
      .map((i) => suggestions[i]);

    for (const suggestion of selected) {
      preview = applySuggestionToSdl(preview, suggestion);
    }

    return preview;
  }, [supergraphSdl, suggestions, selectedSuggestions]);

  // Toggle suggestion selection
  const toggleSelection = (index) => {
    const newSelected = new Set(selectedSuggestions);
    if (newSelected.has(index)) {
      newSelected.delete(index);
    } else {
      newSelected.add(index);
    }
    setSelectedSuggestions(newSelected);
  };

  // Select all filtered suggestions
  const selectAll = () => {
    const indices = filteredSuggestions.map((_, i) =>
      suggestions.indexOf(filteredSuggestions[i]),
    );
    setSelectedSuggestions(new Set(indices));
  };

  // Deselect all
  const deselectAll = () => {
    setSelectedSuggestions(new Set());
  };

  // Apply selected suggestions
  const applySelected = () => {
    const selected = Array.from(selectedSuggestions)
      .filter((i) => suggestions[i])
      .map((i) => suggestions[i]);

    if (selected.length === 0) return;

    onApplyDirectives(selected, previewSdl);
    setSelectedSuggestions(new Set());
  };

  // Dismiss all suggestions
  const dismissAll = () => {
    suggestions.forEach((_, i) => {
      if (selectedSuggestions.has(i)) {
        onDismissSuggestion(i);
      }
    });
    setSelectedSuggestions(new Set());
  };

  if (suggestions.length === 0) {
    return (
      <div className="directive-suggester">
        <EmptyState
          icon="check-circle"
          title="No directive suggestions at this time"
          hint="Compose multiple schemas to generate federation directives"
        />
      </div>
    );
  }

  const selectedCount = selectedSuggestions.size;
  const totalCount = filteredSuggestions.length;

  const handleCopy = () => {
    copyToClipboard(previewSdl);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="directive-suggester">
      {/* Header with stats */}
      <div className="suggester-header">
        <div className="header-title">
          <h3>
            <Icon name="zap" size={15} />
            Federation directives
          </h3>
          <Badge tone="brand">
            {selectedCount}/{totalCount}
          </Badge>
          <Badge tone="neutral">{suggestions.length} total</Badge>
        </div>

        {/* Filters */}
        <div className="filter-group">
          <Select
            size="sm"
            value={filterType}
            onChange={(e) => setFilterType(e.target.value)}
            aria-label="Filter by type"
            options={[
              { value: "all", label: "All Types" },
              { value: "requires", label: "@requires" },
              { value: "extension", label: "Extensions" },
              { value: "composite_key", label: "Composite Keys" },
            ]}
          />
          <Select
            size="sm"
            value={filterSeverity}
            onChange={(e) => setFilterSeverity(e.target.value)}
            aria-label="Filter by severity"
            options={[
              { value: "all", label: "All Severities" },
              { value: "error", label: "Errors" },
              { value: "warning", label: "Warnings" },
              { value: "info", label: "Info" },
            ]}
          />
        </div>
      </div>

      {/* Bulk actions */}
      <div className="bulk-actions">
        <Button
          size="sm"
          variant="secondary"
          onClick={selectAll}
          disabled={selectedCount === totalCount || isLoading}
        >
          Select all ({totalCount})
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={deselectAll}
          disabled={selectedCount === 0 || isLoading}
        >
          Deselect all
        </Button>

        <span className="spacer" />

        <Button
          size="sm"
          variant="tertiary"
          onClick={dismissAll}
          disabled={selectedCount === 0}
        >
          Dismiss
        </Button>
        <Button
          size="sm"
          variant="primary"
          icon={<Icon name="check" size={13} />}
          onClick={applySelected}
          disabled={selectedCount === 0 || isLoading}
          loading={isLoading}
        >
          Apply ({selectedCount})
        </Button>
      </div>

      {/* Suggestions list */}
      <div className="suggestions-list">
        {filteredSuggestions.map((suggestion, _displayIdx) => {
          const actualIndex = suggestions.indexOf(suggestion);
          const isSelected = selectedSuggestions.has(actualIndex);
          const isExpanded = expandedIndex === actualIndex;

          return (
            <div
              key={actualIndex}
              className={`suggestion-item severity-${suggestion.severity} ${
                isSelected ? "selected" : ""
              } ${isExpanded ? "expanded" : ""}`}
            >
              {/* Checkbox and summary */}
              <div className="suggestion-summary">
                <input
                  type="checkbox"
                  checked={isSelected}
                  onChange={() => toggleSelection(actualIndex)}
                  className="suggestion-checkbox"
                  disabled={isLoading}
                  aria-label={`Select suggestion for ${suggestion.typeName}`}
                />

                <div className="summary-content">
                  <Badge tone={SEVERITY_TONE[suggestion.severity] || "neutral"}>
                    {suggestion.severity}
                  </Badge>
                  <Badge tone="neutral">{suggestion.type}</Badge>
                  <span className="type-name">{suggestion.typeName}</span>
                  {suggestion.fieldName && (
                    <span className="field-name">.{suggestion.fieldName}</span>
                  )}
                </div>

                <IconButton
                  icon={
                    <Icon
                      name={isExpanded ? "chevron-up" : "chevron-down"}
                      size={14}
                    />
                  }
                  label={isExpanded ? "Hide details" : "Show details"}
                  size="sm"
                  onClick={() =>
                    setExpandedIndex(isExpanded ? null : actualIndex)
                  }
                />
              </div>

              {/* Details panel */}
              {isExpanded && (
                <div className="suggestion-details">
                  <div className="detail-row">
                    <label>Reason</label>
                    <p>{suggestion.reason}</p>
                  </div>

                  <div className="detail-row">
                    <label>Directive</label>
                    <code>{suggestion.directive}</code>
                  </div>

                  {suggestion.dependencies &&
                    suggestion.dependencies.length > 0 && (
                      <div className="detail-row">
                        <label>Dependencies</label>
                        <div className="dependency-list">
                          {suggestion.dependencies.map((dep) => (
                            <span key={dep} className="dependency-tag">
                              {dep}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                  {suggestion.schemas && (
                    <div className="detail-row">
                      <label>Schemas</label>
                      <div className="schema-list">
                        {suggestion.schemas.map((schema) => (
                          <span key={schema} className="schema-tag">
                            {schema}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {suggestion.fields && suggestion.fields.length > 0 && (
                    <div className="detail-row">
                      <label>Fields</label>
                      <div className="field-list">
                        {suggestion.fields.map((field) => (
                          <span key={field} className="field-tag">
                            {field}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Preview section */}
      {selectedCount > 0 && (
        <div className="preview-section">
          <div className="preview-header">
            <h4>
              <Icon name="eye" size={14} />
              Preview ({selectedCount} suggestion{selectedCount === 1 ? "" : "s"})
            </h4>
            <Button
              size="sm"
              variant="secondary"
              icon={copied ? <Icon name="check" size={13} /> : <Icon name="copy" size={13} />}
              onClick={handleCopy}
              title="Copy preview to clipboard"
            >
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>

          <div className="preview-container">
            <pre className="preview-code">
              <code>{previewSdl}</code>
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Helper: Apply a single suggestion to SDL
 */
function applySuggestionToSdl(sdl, suggestion) {
  if (suggestion.type !== "requires") return sdl;

  const { typeName, fieldName, directive } = suggestion;

  // Find and update the field
  const typeRegex = new RegExp(
    `(type\\s+${typeName}\\s*[^{]*\\{[^}]*?)(\\s+${fieldName}\\s*(?:\\([^)]*\\))?:\\s*[!\\[\\w$]+)(\\s*)`,
    "s",
  );

  return sdl.replace(typeRegex, (match, before, field, after) => {
    if (match.includes("@requires")) {
      return match; // Already has directive
    }
    return `${before}${field} ${directive}${after}`;
  });
}

/**
 * Helper: Copy text to clipboard
 */
function copyToClipboard(text) {
  navigator.clipboard.writeText(text).then(() => {
    // Show brief feedback
    const temp = document.createElement("div");
    temp.textContent = "Copied!";
    temp.className = "copy-feedback";
    document.body.appendChild(temp);
    setTimeout(() => temp.remove(), 1500);
  });
}

export default DirectiveSuggester;