import React, { useState, useEffect, useMemo, useCallback } from "react";
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  useNodesState,
  useEdgesState,
  MarkerType,
  BezierEdge,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import "./ERDiagramPanel.css";
import {
  parseERDiagram,
  generateMermaidER,
  exportMermaidER,
  exportD2Diagram,
} from "../lib/erDiagramParser.js";
import ERDiagramNode from "./ERDiagramNode.jsx";
import { useResolvedTheme } from "../hooks/useResolvedTheme.js";
import {
  Button,
  SegmentedControl,
  EmptyState,
  Icon,
} from "./ui/index.js";

// Self-loop edge for @requires intra-node connections.
// ReactFlow collapses edges where source === target to zero length;
// this custom type applies a curvature so the arc is visible.
function SelfConnectingEdge(props) {
  const {
    sourceX,
    sourceY,
    targetX: _targetX,
    targetY: _targetY,
    ...rest
  } = props;
  // Offset target slightly so BezierEdge computes a visible arc
  return (
    <BezierEdge
      {...rest}
      sourceX={sourceX}
      sourceY={sourceY}
      targetX={sourceX + 1}
      targetY={sourceY - 60}
    />
  );
}

const nodeTypes = {
  entityNode: ERDiagramNode,
};

const edgeTypes = {
  selfConnecting: SelfConnectingEdge,
};

const VIEW_MODE_OPTIONS = [
  { value: "diagram", label: "Diagram" },
  { value: "mermaid", label: "Mermaid" },
];

const MERMAID_VIEW_OPTIONS = [
  { value: "preview", label: "Preview" },
  { value: "code", label: "Code" },
];

export default function ERDiagramPanel({
  supergraphSDL,
  schemas,
  typeSources,
}) {
  const isTest =
    typeof process !== "undefined" &&
    process.env &&
    process.env.NODE_ENV === "test";

  const resolvedTheme = useResolvedTheme();

  const [viewMode, setViewMode] = useState("diagram"); // "diagram" | "mermaid"
  const [mermaidViewMode, setMermaidViewMode] = useState(
    isTest ? "code" : "preview",
  ); // "preview" | "code"
  const [mermaidText, setMermaidText] = useState("");
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);
  const [svgContent, setSvgContent] = useState("");
  const [mermaidRenderError, setMermaidRenderError] = useState(false);

  const erData = useMemo(() => {
    if (!supergraphSDL) return { nodes: [], edges: [], subgraphs: [] };
    return parseERDiagram(supergraphSDL, typeSources, schemas);
  }, [supergraphSDL, typeSources, schemas]);

  useEffect(() => {
    if (erData.nodes.length > 0) {
      setNodes(erData.nodes);
      setEdges(
        erData.edges.map((e) => ({
          ...e,
          markerEnd: e.markerEnd
            ? {
                type: MarkerType.ArrowClosed,
                width: 12,
                height: 12,
                color: e.style?.stroke || "currentColor",
              }
            : undefined,
          markerStart: e.markerStart
            ? {
                type: MarkerType.ArrowClosed,
                width: 12,
                height: 12,
                color: e.style?.stroke || "currentColor",
              }
            : undefined,
        })),
      );
      const mermaid = generateMermaidER(erData);
      setMermaidText(mermaid);
    } else {
      setNodes([]);
      setEdges([]);
      setMermaidText("");
    }
  }, [erData, setNodes, setEdges]);

  // Dynamic visual mermaid rendering — theme follows the resolved app scheme
  useEffect(() => {
    if (
      isTest ||
      viewMode !== "mermaid" ||
      mermaidViewMode !== "preview" ||
      !mermaidText
    ) {
      return;
    }

    const renderDiagram = async () => {
      try {
        const mermaid = (await import("mermaid")).default;
        mermaid.initialize({
          startOnLoad: false,
          theme: resolvedTheme === "dark" ? "dark" : "neutral",
          securityLevel: "loose",
          fontFamily: "Figtree, sans-serif",
          fontSize: 14,
        });

        const randomId = `mermaid-${Math.random().toString(36).substring(2, 9)}`;
        const { svg } = await mermaid.render(randomId, mermaidText);
        setSvgContent(svg);
        setMermaidRenderError(false);
      } catch (error) {
        console.error("Error rendering Mermaid diagram:", error);
        setMermaidRenderError(true);
      }
    };

    renderDiagram();
  }, [viewMode, mermaidViewMode, mermaidText, isTest, resolvedTheme]);

  const handleExportD2 = useCallback(() => {
    exportD2Diagram(erData, "federation-er-diagram.d2");
  }, [erData]);

  const handleExport = useCallback(() => {
    exportMermaidER(erData, "federation-er-diagram.mmd");
  }, [erData]);

  const hasData = erData.nodes.length > 0;

  const displayEdges = useMemo(() => {
    const selectedNodeIds = new Set(
      nodes.filter((n) => n.selected).map((n) => n.id),
    );
    return edges.map((e) => {
      if (
        e.data?.isCrossDomain &&
        !selectedNodeIds.has(e.source) &&
        !selectedNodeIds.has(e.target)
      ) {
        return {
          ...e,
          sourceHandle: undefined,
          targetHandle: undefined,
          style: { ...e.style, strokeWidth: 4, opacity: 0.5 },
        };
      }
      return e;
    });
  }, [edges, nodes]);

  return (
    <div className="er-diagram-panel">
      <div className="er-diagram-toolbar">
        <div className="er-diagram-toolbar__group">
          <SegmentedControl
            options={VIEW_MODE_OPTIONS}
            value={viewMode}
            onChange={setViewMode}
            ariaLabel="ER diagram view"
          />

          {viewMode === "mermaid" && mermaidText && (
            <SegmentedControl
              options={MERMAID_VIEW_OPTIONS}
              value={mermaidViewMode}
              onChange={setMermaidViewMode}
              size="sm"
              ariaLabel="Mermaid view mode"
            />
          )}
        </div>

        {hasData && (
          <div className="er-diagram-toolbar__actions">
            <Button
              size="sm"
              variant="secondary"
              icon={<Icon name="download" size={13} />}
              onClick={handleExport}
              title="Export Mermaid ER diagram"
            >
              Export Mermaid
            </Button>
            <Button
              size="sm"
              variant="secondary"
              icon={<Icon name="download" size={13} />}
              onClick={handleExportD2}
              title="Export D2 UML diagram"
            >
              Export D2
            </Button>
          </div>
        )}
      </div>

      <div className="er-diagram-viewport">
        {viewMode === "diagram" ? (
          hasData ? (
            <ReactFlow
              nodes={nodes}
              edges={displayEdges}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              fitView
              colorMode={resolvedTheme}
              attributionPosition="bottom-right"
            >
              <Background variant="dots" gap={12} size={1} />
              <Controls showInteractive={false} />
              <MiniMap nodeStrokeWidth={3} zoomable pannable />
              {/* Subgraph swimlanes overlay */}
              <SubgraphSwimlanes subgraphs={erData.subgraphs} />
            </ReactFlow>
          ) : (
            <EmptyState
              icon="network"
              title="No supergraph available"
              hint="Generate subgraphs first."
              className="er-diagram-empty"
            />
          )
        ) : (
          <div className="er-diagram-mermaid">
            {mermaidText ? (
              mermaidViewMode === "preview" ? (
                mermaidRenderError ? (
                  <EmptyState
                    icon="alert-triangle"
                    title="Failed to visually render Mermaid diagram"
                    hint="See the Mermaid Code view."
                  />
                ) : (
                  <div
                    className="mermaid-rendered-container"
                    dangerouslySetInnerHTML={{
                      __html:
                        svgContent ||
                        '<div class="mermaid-rendering">Rendering diagram…</div>',
                    }}
                  />
                )
              ) : (
                <div className="er-diagram-mermaid-code-wrap">
                  <pre className="er-diagram-mermaid-code">{mermaidText}</pre>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<Icon name="copy" size={13} />}
                    onClick={() => navigator.clipboard?.writeText(mermaidText)}
                    className="er-diagram-copy-btn"
                  >
                    Copy to clipboard
                  </Button>
                </div>
              )
            ) : (
              <EmptyState
                icon="network"
                title="No supergraph available"
                hint="Generate subgraphs first."
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function SubgraphSwimlanes({ subgraphs }) {
  if (!subgraphs || subgraphs.length === 0) return null;

  return (
    <div className="er-swimlanes-legend">
      {subgraphs.map((sg) => (
        <div key={sg.id} className="er-swimlanes-item">
          <span
            className="er-swimlanes-dot"
            style={{ backgroundColor: sg.color }}
          />
          <span className="er-swimlanes-name">{sg.name}</span>
        </div>
      ))}
    </div>
  );
}
