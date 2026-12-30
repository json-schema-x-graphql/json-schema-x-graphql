import React, { useState, useEffect, useMemo, useRef } from "react";
import { Voyager, sdlToSchema } from "graphql-voyager";
import "graphql-voyager/dist/voyager.css";
import "./VoyagerPanel.css";
import { SegmentedControl, Select } from "./ui/index.js";

// Federation directive/scalar stubs needed by graphql-voyager to parse subgraph SDL without crashing.
// These are only prepended when the SDL does not already declare them (e.g. supergraph SDL already
// includes its own canonical definitions via @link imports).
const FEDERATION_STUB = `
  scalar _FieldSet
  scalar link__Import
  scalar join__Graph

  directive @key(fields: _FieldSet!, resolvable: Boolean = true) repeatable on OBJECT | INTERFACE
  directive @requires(fields: _FieldSet!) on FIELD_DEFINITION
  directive @provides(fields: _FieldSet!) on FIELD_DEFINITION
  directive @external on OBJECT | FIELD_DEFINITION
  directive @extends on OBJECT | INTERFACE
  directive @shareable repeatable on OBJECT | FIELD_DEFINITION
  directive @inaccessible on FIELD_DEFINITION | OBJECT | INTERFACE | UNION | ARGUMENT_DEFINITION | SCALAR | ENUM | ENUM_VALUE | INPUT_OBJECT | INPUT_FIELD_DEFINITION
  directive @override(from: String!, label: String) on FIELD_DEFINITION
  directive @tag(name: String!) repeatable on FIELD_DEFINITION | OBJECT | INTERFACE | UNION | ARGUMENT_DEFINITION | SCALAR | ENUM | ENUM_VALUE | INPUT_OBJECT | INPUT_FIELD_DEFINITION
  directive @composeDirective(name: String!) repeatable on SCHEMA

  directive @join__type(graph: join__Graph!, key: _FieldSet, extension: Boolean! = false, resolvable: Boolean! = true, isInterfaceObject: Boolean! = false) repeatable on OBJECT | INTERFACE | UNION | ENUM | INPUT_OBJECT | SCALAR
  directive @join__field(graph: join__Graph, requires: _FieldSet, provides: _FieldSet, type: String, external: Boolean, override: String, usedOverridden: Boolean) repeatable on FIELD_DEFINITION | INPUT_FIELD_DEFINITION
  directive @join__implements(graph: join__Graph!, interface: String!) repeatable on OBJECT | INTERFACE
  directive @join__unionMember(graph: join__Graph!, member: String!) repeatable on UNION
  directive @join__enumValue(graph: join__Graph!) repeatable on ENUM_VALUE
  directive @join__owner(graph: join__Graph!) on OBJECT | INTERFACE
  directive @join__graph(name: String!, url: String!) on ENUM_VALUE
  directive @link(url: String!, as: String, for: link__Purpose, import: [link__Import]) repeatable on SCHEMA

  enum link__Purpose {
    SECURITY
    EXECUTION
  }
`;

/**
 * Prepares a GraphQL SDL string for graphql-voyager by:
 * 1. Ensuring a root Query type exists (Voyager requires one).
 * 2. Prepending federation type/directive stubs when the SDL does not already
 *    declare them (avoids "duplicate definition" parse errors on supergraph SDL).
 */
function prepareSDLForVoyager(sdl) {
  if (!sdl) return "";
  let prepared = sdl;

  // Append a stub Query type if none is present — Voyager crashes without a root Query.
  if (!/type\s+Query\b/.test(prepared)) {
    prepared += "\n\ntype Query {\n  _dummy: String\n}";
  }

  // Supergraph SDLs already carry their own federation directive definitions via @link.
  // Prepending the stub in that case causes duplicate-definition parse errors.
  const hasFederationDefs =
    /directive\s+@join__type\b/.test(prepared) ||
    /directive\s+@link\b/.test(prepared) ||
    /scalar\s+join__FieldSet\b/.test(prepared);

  if (hasFederationDefs) {
    return prepared;
  }

  return FEDERATION_STUB + "\n" + prepared;
}

// Categorical palette — hues mirror SUBGRAPH_COLORS in lib/erDiagramParser.js
// so subgraphs share one identity across the ER diagram and Voyager views.
const SUBGRAPH_COLORS = [
  { stroke: "#4c7ddd", fill: "#e8eefb", header: "#4c7ddd" }, // blue
  { stroke: "#3e9b6b", fill: "#e7f3ed", header: "#3e9b6b" }, // green
  { stroke: "#d9932b", fill: "#f9efdd", header: "#d9932b" }, // amber
  { stroke: "#9a6bd8", fill: "#f0e9fa", header: "#9a6bd8" }, // purple
  { stroke: "#d95b5b", fill: "#fae9e9", header: "#d95b5b" }, // red
  { stroke: "#2ba8a0", fill: "#e3f4f3", header: "#2ba8a0" }, // teal
  { stroke: "#a9846b", fill: "#f3ece6", header: "#a9846b" }, // tan
  { stroke: "#8291b3", fill: "#eceff5", header: "#8291b3" }, // slate
  { stroke: "#d96ba9", fill: "#fae9f2", header: "#d96ba9" }, // pink
  { stroke: "#5c6bc0", fill: "#e9ebf7", header: "#5c6bc0" }, // indigo
];

const VIEW_OPTIONS = [
  { value: "supergraph", label: "Supergraph" },
  { value: "subgraph", label: "Per-Subgraph" },
];

function getSchemaColor(index) {
  return SUBGRAPH_COLORS[index % SUBGRAPH_COLORS.length];
}

function buildColorStyles(typeSources, schemas) {
  if (!typeSources || Object.keys(typeSources).length === 0) return "";

  const schemaIndexMap = new Map();
  schemas.forEach((s, idx) => schemaIndexMap.set(s.id, idx));

  const lines = [];
  for (const [typeName, sourceIds] of Object.entries(typeSources)) {
    if (!sourceIds || sourceIds.length === 0) continue;
    // Use the first source to determine color
    const sourceId = sourceIds[0];
    const idx = schemaIndexMap.get(sourceId) ?? 0;
    const color = getSchemaColor(idx);
    const safeId = `TYPE::${typeName}`;
    const escapedId = safeId.replace(/\\/g, "\\\\").replace(/:/g, "\\:");
    lines.push(
      `#${escapedId}.node polygon { stroke: ${color.stroke} !important; fill: ${color.fill} !important; }`,
      `#${escapedId}.node .type-title polygon { fill: ${color.header} !important; }`,
    );
  }
  return lines.join("\n");
}

export default function VoyagerPanel({
  supergraphSDL,
  subgraphsMap,
  schemas,
  typeSources,
}) {
  const [viewMode, setViewMode] = useState("supergraph"); // "supergraph" | "subgraph"
  const [selectedSubgraphId, setSelectedSubgraphId] = useState("");
  const styleRef = useRef(null);
  const containerRef = useRef(null);

  const subgraphEntries = useMemo(() => {
    if (!subgraphsMap) return [];
    return Array.from(subgraphsMap.entries()).map(([id, sdl]) => {
      const schema = schemas.find((s) => s.id === id);
      return { id, sdl, name: schema?.name || id };
    });
  }, [subgraphsMap, schemas]);

  useEffect(() => {
    if (subgraphEntries.length > 0 && !selectedSubgraphId) {
      setSelectedSubgraphId(subgraphEntries[0].id);
    }
  }, [subgraphEntries, selectedSubgraphId]);

  const schema = useMemo(() => {
    try {
      if (viewMode === "supergraph") {
        if (!supergraphSDL) return null;
        return sdlToSchema(prepareSDLForVoyager(supergraphSDL));
      } else {
        const sdl = subgraphsMap?.get(selectedSubgraphId);
        if (!sdl) return null;
        return sdlToSchema(prepareSDLForVoyager(sdl));
      }
    } catch (error) {
      console.error("Failed to parse SDL for Voyager:", error);
      return null;
    }
  }, [viewMode, supergraphSDL, subgraphsMap, selectedSubgraphId]);

  // Inject color styles for supergraph view
  useEffect(() => {
    if (viewMode !== "supergraph" || !typeSources) {
      if (styleRef.current) {
        styleRef.current.remove();
        styleRef.current = null;
      }
      return;
    }

    const css = buildColorStyles(typeSources, schemas);
    if (!css) return;

    // Remove old style tag
    if (styleRef.current) {
      styleRef.current.remove();
    }

    const style = document.createElement("style");
    style.setAttribute("data-voyager-colors", "true");
    style.textContent = css;
    document.head.appendChild(style);
    styleRef.current = style;

    return () => {
      if (styleRef.current) {
        styleRef.current.remove();
        styleRef.current = null;
      }
    };
  }, [viewMode, typeSources, schemas]);

  const hasData = schema != null;

  return (
    <div className="voyager-panel" ref={containerRef}>
      <div className="voyager-toolbar">
        <SegmentedControl
          options={VIEW_OPTIONS}
          value={viewMode}
          onChange={setViewMode}
          ariaLabel="Voyager view"
        />

        {viewMode === "subgraph" && (
          <Select
            size="sm"
            className="voyager-select"
            value={selectedSubgraphId}
            onChange={(e) => setSelectedSubgraphId(e.target.value)}
            aria-label="Select subgraph"
            options={subgraphEntries.map((sg) => ({
              value: sg.id,
              label: sg.name,
            }))}
          />
        )}

        {viewMode === "supergraph" && schemas.length > 0 && (
          <div className="voyager-legend">
            {schemas.map((s, idx) => {
              const color = getSchemaColor(idx);
              return (
                <span key={s.id} className="voyager-legend-item">
                  <span
                    className="voyager-legend-dot"
                    style={{ backgroundColor: color.header }}
                  />
                  {s.name}
                </span>
              );
            })}
          </div>
        )}
      </div>

      <div className="voyager-viewport">
        {hasData ? (
          <Voyager
            introspection={schema}
            displayOptions={{
              skipRelay: true,
              skipDeprecated: true,
              showLeafFields: true,
              sortByAlphabet: false,
              hideRoot: false,
            }}
            hideDocs={false}
            hideSettings={false}
            hideVoyagerLogo={true}
          />
        ) : (
          <div className="voyager-empty">
            <p>
              {viewMode === "supergraph"
                ? "No supergraph available. Generate subgraphs first."
                : "No subgraph selected."}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}