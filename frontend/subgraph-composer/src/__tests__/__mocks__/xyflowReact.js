/**
 * Shared jest mock for @xyflow/react.
 *
 * v13 of @xyflow/react is ESM-only, which breaks jest's CJS require chain
 * (ERR_REQUIRE_ESM). Tests never need the real canvas rendering, so we mock
 * the package wholesale. Register with:
 *   jest.mock("@xyflow/react", () => require("./__mocks__/xyflowReact.js"));
 */
const React = require("react");

module.exports = {
  ReactFlow: ({ children, nodes, edges }) => (
    <div data-testid="react-flow">
      <div data-testid="rf-nodes">{nodes.length} nodes</div>
      <div data-testid="rf-edges">{edges.length} edges</div>
      {children}
    </div>
  ),
  Background: () => <div data-testid="background" />,
  Controls: () => <div data-testid="controls" />,
  MiniMap: () => <div data-testid="minimap" />,
  Handle: ({ position }) => <div data-testid={`handle-${position}`} />,
  Position: { Top: "top", Bottom: "bottom", Left: "left", Right: "right" },
  BezierEdge: () => <div data-testid="bezier-edge" />,
  MarkerType: { ArrowClosed: "arrowclosed" },
  useNodesState: (initial) => {
    const [nodes, setNodes] = React.useState(initial);
    const onChange = React.useCallback((changes) => {
      setNodes((prev) =>
        prev.map((n) => {
          const change = changes.find((c) => c.id === n.id);
          return change ? { ...n, ...change } : n;
        }),
      );
    }, []);
    return [nodes, setNodes, onChange];
  },
  useEdgesState: (initial) => {
    const [edges, setEdges] = React.useState(initial);
    const onChange = React.useCallback((changes) => {
      setEdges((prev) =>
        prev.map((e) => {
          const change = changes.find((c) => c.id === e.id);
          return change ? { ...e, ...change } : e;
        }),
      );
    }, []);
    return [edges, setEdges, onChange];
  },
};
