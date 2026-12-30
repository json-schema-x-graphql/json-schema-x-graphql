import React from "react";
import { Handle, Position } from "@xyflow/react";
import { isComplexType } from "../lib/erDiagramParser.js";
import "./ERDiagramNode.css";

/* Directive badge tones — mapped to design-system status colors. */
const BADGE_TONES = {
  "@key": "key",
  "@requires": "requires",
  "@provides": "provides",
  "@external": "external",
  "@override": "override",
};

function DirectiveBadge({ name }) {
  const tone = BADGE_TONES[name] || "neutral";
  return (
    <span
      className={`directive-badge directive-badge--${tone}`}
      title={name}
    >
      {name.replace("@", "")}
    </span>
  );
}

// Convert hex to rgba for the data-driven per-subgraph color tints
// (node header wash, handle glow, footer source chips). These intentionally
// stay inline because the hue comes from the diagram data, not the theme.
const hexToRgba = (hex, alpha) => {
  if (!hex || !hex.startsWith("#")) return `rgba(255,255,255,${alpha})`;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

export default function ERDiagramNode({ data }) {
  const { label, fields, directives, color, sourceNames } = data;
  const headerBg = hexToRgba(color, 0.14);

  return (
    <div
      className="er-node"
      style={{
        "--node-color": color,
        borderTopColor: color,
      }}
    >
      <Handle
        type="target"
        position={Position.Top}
        className="er-handle top-handle"
        style={{ backgroundColor: color }}
      />
      <div className="er-node-header" style={{ background: headerBg }}>
        <div className="er-node-title-wrapper">
          <div className="er-node-title">{label}</div>
        </div>
        {directives && directives.length > 0 && (
          <div className="er-node-directives">
            {directives.map((d, i) => (
              <DirectiveBadge key={i} name={d.name} />
            ))}
          </div>
        )}
      </div>
      <div className="er-node-body">
        {fields && fields.length > 0 ? (
          <ul className="er-node-fields">
            {fields.map((field, idx) => {
              const isExternal = field.directives?.some(
                (d) => d.name === "@external",
              );
              const isScalar = !isComplexType(field.type);
              const isKey = field.directives?.some((d) => d.name === "@key");
              const shouldHide = isScalar && !isKey;

              return (
                <li
                  key={idx}
                  className={`er-node-field ${isExternal ? "external-field" : ""} ${shouldHide ? "hide-by-default" : ""}`}
                >
                  <Handle
                    type="target"
                    position={Position.Left}
                    id={`target-${field.name}`}
                    className="er-handle side-handle"
                    style={{ opacity: 0 }}
                  />
                  <span className="field-name">{field.name}</span>
                  <span
                    className={`field-type ${isScalar ? "is-scalar" : "is-complex"}`}
                  >
                    {field.type}
                  </span>
                  {field.directives && field.directives.length > 0 && (
                    <span className="field-badges">
                      {field.directives.map((d, i) => (
                        <DirectiveBadge key={i} name={d.name} />
                      ))}
                    </span>
                  )}
                  <Handle
                    type="source"
                    position={Position.Right}
                    id={`source-${field.name}`}
                    className="er-handle side-handle"
                    style={{ opacity: 0 }}
                  />
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="er-node-empty">No fields</div>
        )}
      </div>
      {sourceNames && sourceNames.length > 0 && (
        <div className="er-node-footer">
          {sourceNames.map((name, i) => (
            <span
              key={i}
              className="er-node-source"
              style={{ color: color, borderColor: hexToRgba(color, 0.35) }}
            >
              {name}
            </span>
          ))}
        </div>
      )}
      <Handle
        type="source"
        position={Position.Bottom}
        className="er-handle bottom-handle"
        style={{ backgroundColor: color }}
      />
    </div>
  );
}