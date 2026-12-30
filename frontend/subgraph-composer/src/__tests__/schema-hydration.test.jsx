/**
 * Regression tests for the schema hydration race on reload.
 *
 * Previously useSchemaManager hydrated schemas from localStorage in a
 * mount-time effect, while App's template-seeding effect guarded on the
 * FIRST render's (still empty) schemas — so on reload it seeded 3 templates
 * on top of the 3 restored schemas (3 -> 6). Hydration is now synchronous
 * via lazy useState initializers, so the seeding effect sees the restored
 * list and skips.
 */

import { render, waitFor } from "@testing-library/react";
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

const STORED_SCHEMAS = [
  {
    id: "stored-1",
    name: "Stored One",
    content: "{}",
    lastModified: 1700000000000,
    enabled: true,
  },
  {
    id: "stored-2",
    name: "Stored Two",
    content: "{}",
    lastModified: 1700000001000,
    enabled: true,
  },
  {
    id: "stored-3",
    name: "Stored Three",
    content: "{}",
    lastModified: 1700000002000,
    enabled: true,
  },
];

function seedLocalStorage() {
  localStorage.setItem(
    "subgraph-composer-schemas",
    JSON.stringify(STORED_SCHEMAS),
  );
  localStorage.setItem("subgraph-composer-active-schema-id", "stored-1");
}

function renderedSchemaNames() {
  return Array.from(document.querySelectorAll(".schema-item .schema-name")).map(
    (el) => el.textContent,
  );
}

describe("Schema hydration on mount", () => {
  test("should not duplicate saved schemas with templates on reload", async () => {
    seedLocalStorage();

    render(<App />);

    // Exactly the 3 stored schemas must render — if hydration raced the
    // template-seeding effect, this would grow to 6.
    await waitFor(() => {
      expect(document.querySelectorAll(".schema-item").length).toBe(3);
    });

    // The rendered items are the stored ones, not freshly seeded templates.
    expect(renderedSchemaNames().sort()).toEqual([
      "Stored One",
      "Stored Three",
      "Stored Two",
    ]);

    // The saved active schema id must be restored and marked active.
    const activeItem = document.querySelector(".schema-item.active");
    expect(activeItem).not.toBeNull();
    expect(activeItem.querySelector(".schema-name").textContent).toBe(
      "Stored One",
    );

    // Count must stay at 3 after effects settle.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(document.querySelectorAll(".schema-item").length).toBe(3);
  });

  test("should seed 3 template schemas on first run with empty storage", async () => {
    render(<App />);

    await waitFor(() => {
      expect(document.querySelectorAll(".schema-item").length).toBe(3);
    });

    // First-run seeding must persist the seeded templates.
    const stored = localStorage.getItem("subgraph-composer-schemas");
    expect(stored).toBeTruthy();
    expect(JSON.parse(stored)).toHaveLength(3);
  });
});
