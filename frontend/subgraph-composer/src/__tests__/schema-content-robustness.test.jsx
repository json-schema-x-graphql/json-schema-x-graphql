/**
 * Regression tests for schema-content robustness:
 *  - BOM-prefixed (U+FEFF) JSON must convert instead of failing at
 *    "line 1 column 1" (Firefox's JSON.parse error wording).
 *  - Genuinely invalid content must produce an actionable banner
 *    (schema name + content snippet) while the rest still composes.
 */

import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import App from "../App";

jest.mock("../components/CodeMirrorEditor", () => {
  const React = require("react");
  return {
    __esModule: true,
    default: React.forwardRef(({ value, onChange }, ref) => {
      React.useImperativeHandle(ref, () => ({
        getValue: () => value,
        setValue: (v) => {
          if (onChange) onChange(v);
        },
        focus: () => {},
      }));
      return (
        <textarea
          data-testid="mock-codemirror-editor"
          value={value || ""}
          onChange={(e) => onChange && onChange(e.target.value)}
        />
      );
    }),
  };
});

const SCHEMAS_KEY = "subgraph-composer-schemas";
const ACTIVE_KEY = "subgraph-composer-active-schema-id";

const GOOD = JSON.stringify({
  type: "object",
  title: "Good",
  properties: { id: { type: "string" } },
});

function seed(schemas) {
  localStorage.setItem(SCHEMAS_KEY, JSON.stringify(schemas));
  localStorage.setItem(ACTIVE_KEY, schemas[0].id);
}

async function clickGenerate() {
  await waitFor(() => {
    const btn = screen.getByRole("button", { name: /generate/i });
    fireEvent.click(btn);
  }, { timeout: 5000 });
}

describe("Schema content robustness", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test("BOM-prefixed JSON schema converts without a failure banner", async () => {
    seed([
      {
        id: "s-bom",
        name: "BOM Schema",
        content: "\uFEFF" + GOOD,
        enabled: true,
        lastModified: Date.now(),
      },
    ]);

    render(<App />);
    await clickGenerate();

    await waitFor(
      () => {
        expect(document.querySelector(".sdl-display")).toBeInTheDocument();
      },
      { timeout: 5000 },
    );
    expect(
      document.querySelector(".generation-banner"),
    ).not.toBeInTheDocument();
  }, 15000);

  test("invalid content yields an actionable banner while the rest composes", async () => {
    seed([
      {
        id: "s-bad",
        name: "User Entity (Owner - Scalars)",
        content: "User Entity (Owner - Scalars)",
        enabled: true,
        lastModified: Date.now(),
      },
      {
        id: "s-good",
        name: "Good Schema",
        content: GOOD,
        enabled: true,
        lastModified: Date.now(),
      },
    ]);

    render(<App />);
    await clickGenerate();

    await waitFor(
      () => {
        const banner = document.querySelector(".generation-banner");
        expect(banner).toBeInTheDocument();
        // Count-agnostic: on this base the template-seeding race adds the
        // default templates alongside the seeded schemas (fixed separately
        // in PR #483), so only the failing-schema facts are asserted here.
        expect(banner.textContent).toMatch(
          /1 of [0-9]+ schemas failed to convert/,
        );
        expect(banner.textContent).toMatch(/content begins with/);
        expect(banner.textContent).toMatch(/User Entity/);
      },
      { timeout: 5000 },
    );

    // The valid schema still composed.
    expect(document.querySelector(".sdl-display")).toBeInTheDocument();
  }, 15000);
});