import React, {
  useState,
  useCallback,
  useEffect,
  useRef,
  Suspense,
} from "react";
import "./App.css";
import SchemaManager from "./components/SchemaManager.jsx";
import SchemaEditor from "./components/SchemaEditor.jsx";
import ErrorBoundary from "./components/ErrorBoundary.jsx";
import DirectiveSuggester from "./components/DirectiveSuggester.jsx";
import SubgraphEditor from "./components/SubgraphEditor.jsx";
import SettingsPanel from "./components/SettingsPanel.jsx";
import { useSchemaManager } from "./hooks/useSchemaManager.js";
import { useSubgraphGenerator } from "./hooks/useSubgraphGenerator.js";
import { useComposition } from "./hooks/useComposition.js";
import { useDirectiveSuggestions } from "./hooks/useDirectiveSuggestions.js";
import { useSettings } from "./hooks/useSettings.js";
import { useTheme } from "./hooks/useTheme.js";
import { getTemplate } from "./lib/templates.js";
import {
  normalizeSchemaContent,
  describeJsonParseError,
} from "./lib/schemaContent.js";
import {
  Button,
  IconButton,
  Badge,
  Tabs,
  Modal,
  EmptyState,
  Icon,
} from "./components/ui/index.js";

// Lazy-load ER diagram panel to avoid bundling @xyflow/react on initial load
const ERDiagramPanel = React.lazy(
  () => import("./components/ERDiagramPanel.jsx"),
);

// Layout constants — keep in sync with App.css (.app-main padding, .resizer-col width)
const MAIN_PAD = 12;
const RESIZER_W = 12;

const THEME_META = {
  light: { icon: "sun", label: "Light theme" },
  dark: { icon: "moon", label: "Dark theme" },
  system: { icon: "monitor", label: "System theme" },
};

export default function App() {
  const [showSettings, setShowSettings] = useState(false);
  const [activeTab, setActiveTab] = useState("editor"); // "editor" | "visualize"
  // Surfaces conversion/composition failures in the UI instead of only the
  // console — a silent no-op on Generate is indistinguishable from a broken
  // button. { message, details: [{ name, error }] } | null
  const [generationIssues, setGenerationIssues] = useState(null);

  const [sidebarWidth, setSidebarWidth] = useState(300);
  const [editorWidth, setEditorWidth] = useState(640);

  const sidebarWidthRef = useRef(300);
  const editorWidthRef = useRef(640);
  const containerRef = useRef(null);
  const isResizingSidebar = useRef(false);
  const isResizingEditor = useRef(false);

  const { theme, resolvedTheme, setTheme, cycleTheme } = useTheme();

  const [isMobile, setIsMobile] = useState(window.innerWidth <= 768);
  const [mobileView, setMobileView] = useState("schemas"); // "schemas" | "editor" | "preview"

  useEffect(() => {
    const handleResize = () => {
      setIsMobile(window.innerWidth <= 768);
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  useEffect(() => {
    sidebarWidthRef.current = sidebarWidth;
  }, [sidebarWidth]);

  useEffect(() => {
    editorWidthRef.current = editorWidth;
  }, [editorWidth]);

  const handleMouseMove = useCallback(
    (e) => {
      if (isMobile) return;
      if (!containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      if (isResizingSidebar.current) {
        const newWidth = e.clientX - rect.left - MAIN_PAD;
        if (newWidth >= 220 && newWidth <= 500) {
          setSidebarWidth(newWidth);
        }
      } else if (isResizingEditor.current) {
        const newWidth =
          e.clientX - rect.left - MAIN_PAD - sidebarWidthRef.current - RESIZER_W;
        if (newWidth >= 350) {
          setEditorWidth(newWidth);
        }
      }
    },
    [isMobile],
  );

  const handleMouseUp = useCallback(() => {
    isResizingSidebar.current = false;
    isResizingEditor.current = false;
    document.removeEventListener("mousemove", handleMouseMove);
    document.removeEventListener("mouseup", handleMouseUp);
  }, [handleMouseMove]);

  const startResizeSidebar = useCallback(
    (e) => {
      e.preventDefault();
      isResizingSidebar.current = true;
      document.addEventListener("mousemove", handleMouseMove);
      document.addEventListener("mouseup", handleMouseUp);
    },
    [handleMouseMove, handleMouseUp],
  );

  const startResizeEditor = useCallback(
    (e) => {
      e.preventDefault();
      isResizingEditor.current = true;
      document.addEventListener("mousemove", handleMouseMove);
      document.addEventListener("mouseup", handleMouseUp);
    },
    [handleMouseMove, handleMouseUp],
  );

  useEffect(() => {
    return () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
    };
  }, [handleMouseMove, handleMouseUp]);

  const {
    schemas,
    activeSchemaId,
    setActiveSchemaId,
    addSchema,
    removeSchema,
    updateSchema,
    renameSchema,
    reorderSchemas,
    clearAll,
    toggleSchema,
  } = useSchemaManager();

  const { generateSubgraph, subgraphs, subgraphsMap, isLoading } =
    useSubgraphGenerator();

  const {
    supergraphSDL,
    compositionStats,
    compositionErrors,
    typeSources,
    compose,
  } = useComposition();

  const {
    suggestions,
    isLoading: suggestionsLoading,
    showSuggestions,
    generateSuggestions,
    applySuggestions,
    dismissSuggestion,
    setShowSuggestions,
  } = useDirectiveSuggestions();

  const {
    settings,
    isDirty,
    updateSetting,
    updateSettings,
    saveSettings,
    resetToDefaults,
    getConverterOptions,
  } = useSettings();

  const activeSchema = schemas.find((s) => s.id === activeSchemaId);

  // Initialize with 3 template schemas on mount
  useEffect(() => {
    if (schemas.length === 0) {
      const templates = ["basic_scalars", "enums", "nested_objects"];
      let firstSchemaId = null;
      templates.forEach((templateKey) => {
        if (schemas.length < 10) {
          const template = getTemplate(templateKey);
          if (template) {
            const newSchema = addSchema(template.name, template.content);
            if (!firstSchemaId) firstSchemaId = newSchema.id;
          }
        }
      });
      if (firstSchemaId) {
        setActiveSchemaId(firstSchemaId);
      }
    }
  }, []); // Only run once on mount

  // Only call generateSuggestions when the supergraphSDL string actually changes.
  // Using a ref to track the previous value avoids the infinite loop caused by
  // `subgraphs` being a new array reference on every render.
  const prevSDLRef = useRef(null);
  useEffect(() => {
    if (
      supergraphSDL &&
      supergraphSDL !== prevSDLRef.current &&
      subgraphs.length > 1
    ) {
      prevSDLRef.current = supergraphSDL;
      generateSuggestions(subgraphs, supergraphSDL);
    }
  }, [supergraphSDL]); // eslint-disable-line react-hooks/exhaustive-deps

  // Reset active tab to editor if supergraphSDL is cleared
  useEffect(() => {
    if (!supergraphSDL && activeTab === "visualize") {
      setActiveTab("editor");
    }
  }, [supergraphSDL, activeTab]);

  const handleGenerate = useCallback(async () => {
    if (schemas.length === 0) {
      console.warn("No schemas to generate");
      return;
    }

    setGenerationIssues(null);

    try {
      const converterOptions = getConverterOptions();

      // Generate subgraphs only for ENABLED schemas
      const enabledSchemas = schemas.filter((s) => s.enabled);
      if (enabledSchemas.length === 0) {
        console.warn("No enabled schemas to generate");
        setGenerationIssues({
          message: "No schemas are enabled. Enable at least one schema to compose.",
          details: [],
        });
        return;
      }

      const results = await Promise.all(
        enabledSchemas.map((schema) => {
          try {
            // BOM/whitespace tolerance: a leading U+FEFF or stray whitespace
            // would otherwise fail JSON.parse at line 1 column 1.
            const parsed = JSON.parse(normalizeSchemaContent(schema.content));
            return generateSubgraph(parsed, schema.id, converterOptions);
          } catch (error) {
            console.error(`Failed to parse schema ${schema.id}:`, error);
            return {
              success: false,
              error: describeJsonParseError(error, schema.content),
              sdl: null,
            };
          }
        }),
      );

      // Per-schema failures, in display order
      const failures = enabledSchemas
        .map((schema, idx) => ({ name: schema.name, error: results[idx]?.error }))
        .filter((f) => f.error);

      // Check if at least one succeeded
      const successfulResults = results.filter((r) => r.success);
      if (successfulResults.length > 0) {
        // Build map directly from results - Map<schemaId, sdlString>
        const enabledSubgraphsMap = new Map();
        enabledSchemas.forEach((schema, idx) => {
          const result = results[idx];
          if (result.success && result.sdl) {
            enabledSubgraphsMap.set(schema.id, result.sdl);
          }
        });

        // Compose only enabled subgraphs into supergraph
        if (enabledSubgraphsMap.size > 0) {
          compose(enabledSubgraphsMap);
        }

        if (failures.length > 0) {
          setGenerationIssues({
            message: `${failures.length} of ${enabledSchemas.length} schemas failed to convert. The supergraph was composed from the rest.`,
            details: failures,
          });
        }
      } else {
        console.error("All enabled schemas failed to convert", failures);
        setGenerationIssues({
          message: "All enabled schemas failed to convert.",
          details: failures,
        });
      }
    } catch (error) {
      console.error("Failed to generate subgraphs:", error);
      setGenerationIssues({
        message: "Failed to generate subgraphs.",
        details: [{ name: "", error: error.message }],
      });
    }
  }, [schemas, generateSubgraph, subgraphsMap, compose, getConverterOptions]);

  const handleAddSchema = useCallback(async () => {
    if (schemas.length >= 10) {
      alert("Maximum 10 schemas allowed");
      return;
    }
    const newSchema = addSchema();
    setActiveSchemaId(newSchema.id);
  }, [schemas.length, addSchema, setActiveSchemaId]);

  const handleAddWithTemplate = useCallback(
    (template) => {
      if (schemas.length >= 10) {
        alert("Maximum 10 schemas allowed");
        return;
      }
      const newSchema = addSchema(template.name, template.content);
      setActiveSchemaId(newSchema.id);
    },
    [schemas.length, addSchema, setActiveSchemaId],
  );

  const handleApplyDirectives = useCallback(
    (selectedSuggestions, newSdl) => {
      // Apply suggestions and update composition
      applySuggestions(selectedSuggestions, newSdl);
      compose(subgraphsMap);
      setShowSuggestions(false);
    },
    [applySuggestions, subgraphsMap, compose, setShowSuggestions],
  );

  const handleDismissSuggestion = useCallback(
    (index) => {
      dismissSuggestion(index);
    },
    [dismissSuggestion],
  );

  const themeMeta = THEME_META[resolvedTheme] || THEME_META.system;

  const previewTabs = [
    { value: "editor", label: "Preview", icon: <Icon name="eye" size={14} /> },
    ...(supergraphSDL
      ? [
          {
            value: "visualize",
            label: "Visualize",
            icon: <Icon name="network" size={14} />,
          },
        ]
      : []),
  ];

  return (
    <ErrorBoundary>
      <div className="app-container">
        <header className="app-header">
          <div className="app-brand">
            <span className="app-brand__mark" aria-hidden="true">
              <Icon name="network" size={18} strokeWidth={2} />
            </span>
            <span className="app-brand__text">
              <span className="app-brand__title">Subgraph Composer</span>
              <span className="app-brand__subtitle">
                JSON Schema → GraphQL supergraph
              </span>
            </span>
          </div>

          <div className="app-header__spacer" />

          {schemas.length > 0 && (
            <div className="app-header__stats">
              <Badge tone="neutral">
                {schemas.length} schema{schemas.length === 1 ? "" : "s"}
              </Badge>
              {compositionStats && (
                <Badge tone="brand">
                  {compositionStats.totalTypes} types ·{" "}
                  {compositionStats.totalFields} fields
                </Badge>
              )}
            </div>
          )}

          <div className="app-header__actions">
            <IconButton
              icon={<Icon name={themeMeta.icon} size={16} />}
              label={`${themeMeta.label} — click to change`}
              onClick={cycleTheme}
            />
            <IconButton
              icon={<Icon name="settings" size={16} />}
              label="Open settings"
              onClick={() => setShowSettings(true)}
            />
          </div>
        </header>

        {isMobile && (
          <div className="mobile-tabs" role="group" aria-label="Views">
            {[
              { id: "schemas", label: "Schemas", icon: "layers" },
              { id: "editor", label: "Editor", icon: "code" },
              { id: "preview", label: "Preview", icon: "eye" },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                aria-pressed={mobileView === tab.id}
                className={`mobile-tab ${mobileView === tab.id ? "active" : ""}`}
                onClick={() => setMobileView(tab.id)}
              >
                <Icon name={tab.icon} size={14} />
                {tab.label}
              </button>
            ))}
          </div>
        )}

        <main
          className={`app-main ${isMobile ? "mobile-layout" : ""}`}
          ref={containerRef}
        >
          <div
            className={`sidebar ${isMobile && mobileView !== "schemas" ? "mobile-hidden" : ""}`}
            style={{
              width: isMobile ? "100%" : sidebarWidth,
              flex: isMobile ? "1" : "none",
            }}
          >
            <SchemaManager
              schemas={schemas}
              activeSchemaId={activeSchemaId}
              onSelect={(id) => {
                setActiveSchemaId(id);
                if (isMobile) setMobileView("editor");
              }}
              onAdd={handleAddSchema}
              onAddWithTemplate={handleAddWithTemplate}
              onRemove={removeSchema}
              onRename={renameSchema}
              onReorder={reorderSchemas}
              onClear={clearAll}
              onToggleSchema={toggleSchema}
              isLoading={isLoading}
            />
          </div>

          {!isMobile && (
            <div
              className="resizer-col"
              onMouseDown={startResizeSidebar}
              role="separator"
              aria-orientation="vertical"
            />
          )}

          <div
            className={`editor-column ${isMobile && mobileView !== "editor" ? "mobile-hidden" : ""}`}
            style={{
              display: isMobile && mobileView !== "editor" ? "none" : "flex",
              width: isMobile ? "100%" : editorWidth,
              flex: isMobile ? "1" : "none",
            }}
          >
            <div className="editor-surface">
              {activeSchema ? (
                <SchemaEditor
                  schema={activeSchema}
                  onUpdate={(content) => updateSchema(activeSchema.id, content)}
                  onGenerate={handleGenerate}
                  isLoading={isLoading}
                />
              ) : (
                <EmptyState
                  icon="file-text"
                  title="No schema selected"
                  hint="Add a schema to start composing your supergraph."
                  action={
                    <Button variant="primary" onClick={handleAddSchema}>
                      Add your first schema
                    </Button>
                  }
                />
              )}
            </div>
            {/* Federation Directive Suggestions */}
            {showSuggestions && suggestions.length > 0 && (
              <div className="directives-surface">
                <DirectiveSuggester
                  suggestions={suggestions}
                  supergraphSdl={supergraphSDL}
                  onApplyDirectives={handleApplyDirectives}
                  onDismissSuggestion={handleDismissSuggestion}
                  isLoading={suggestionsLoading}
                />
              </div>
            )}
          </div>

          {!isMobile && (
            <div
              className="resizer-col"
              onMouseDown={startResizeEditor}
              role="separator"
              aria-orientation="vertical"
            />
          )}

          <div
            className={`preview-column ${isMobile && mobileView !== "preview" ? "mobile-hidden" : ""}`}
            style={{
              display: isMobile && mobileView !== "preview" ? "none" : "flex",
            }}
          >
            <div className="preview-toolbar">
              <Tabs
                items={previewTabs}
                value={activeTab}
                onChange={setActiveTab}
                ariaLabel="Preview views"
              />
            </div>

            <div className="preview-body">
              {generationIssues && (
                <div className="generation-banner" role="alert">
                  <span className="generation-banner__icon">
                    <Icon name="alert-triangle" size={15} />
                  </span>
                  <div className="generation-banner__body">
                    <strong>{generationIssues.message}</strong>
                    {generationIssues.details?.length > 0 && (
                      <ul className="generation-banner__list">
                        {generationIssues.details.map((d, i) => (
                          <li key={i}>
                            {d.name && <code>{d.name}</code>} {d.error}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <IconButton
                    icon={<Icon name="x" size={13} />}
                    label="Dismiss generation errors"
                    size="sm"
                    onClick={() => setGenerationIssues(null)}
                  />
                </div>
              )}

              {activeTab === "editor" ? (
                <>
                  {/* Subgraph Editor for the active subgraph with SDL/Stats */}
                  {subgraphs && subgraphs.length > 0 ? (
                    <SubgraphEditor
                      subgraph={{
                        name: activeSchema?.name || "Subgraph 1",
                        content: subgraphs[0].sdl || "",
                      }}
                      onUpdate={(_content) => {
                        /* TODO: implement subgraph update logic */
                      }}
                      isLoading={isLoading}
                      sdl={supergraphSDL}
                      stats={compositionStats}
                      errors={compositionErrors}
                      schemas={schemas}
                      subgraphCount={subgraphs.length}
                    />
                  ) : (
                    <EmptyState
                      icon="zap"
                      title="Ready to compose"
                      hint="Convert your schemas into a unified GraphQL supergraph."
                    />
                  )}
                </>
              ) : activeTab === "visualize" ? (
                <Suspense
                  fallback={
                    <EmptyState icon="loader" title="Loading diagram…" />
                  }
                >
                  <ERDiagramPanel
                    supergraphSDL={supergraphSDL}
                    schemas={schemas}
                    typeSources={typeSources}
                  />
                </Suspense>
              ) : (
                <div />
              )}
            </div>
          </div>
        </main>

        <footer className="app-footer">
          <span>
            Powered by <code>@json-schema-x-graphql/core</code> &amp;
            graphql-editor
          </span>
        </footer>

        {/* Settings Modal */}
        <Modal
          open={showSettings}
          onClose={() => setShowSettings(false)}
          title="Settings"
          width="lg"
          className="settings-modal"
        >
          <SettingsPanel
            settings={settings}
            onUpdateSetting={updateSetting}
            onUpdateSettings={updateSettings}
            onSaveSettings={saveSettings}
            onResetDefaults={resetToDefaults}
            isDirty={isDirty}
            onClose={() => setShowSettings(false)}
            theme={theme}
            onThemeChange={setTheme}
          />
        </Modal>
      </div>
    </ErrorBoundary>
  );
}