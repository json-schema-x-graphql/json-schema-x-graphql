import { useState, useCallback, useEffect } from "react";

const STORAGE_KEY = "subgraph-composer-schemas";
const ACTIVE_ID_KEY = "subgraph-composer-active-schema-id";

// Hydrate synchronously (lazy useState initializers) so consumers like App's
// template-seeding effect see the restored schemas on the first render instead
// of racing a mount-time effect.
function readStoredSchemas() {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (!stored) return [];
  try {
    const parsed = JSON.parse(stored);
    if (!Array.isArray(parsed)) {
      console.error(
        "Failed to load schemas from localStorage: expected an array",
      );
      return [];
    }
    return parsed;
  } catch (error) {
    console.error("Failed to load schemas from localStorage:", error);
    return [];
  }
}

function readStoredActiveId(schemas) {
  const storedActiveId = localStorage.getItem(ACTIVE_ID_KEY);
  if (schemas.length > 0) {
    // Restore activeSchemaId if present and valid, else default to first
    if (storedActiveId && schemas.some((s) => s.id === storedActiveId)) {
      return storedActiveId;
    }
    return schemas[0].id;
  }
  return null;
}

export function useSchemaManager() {
  const [schemas, setSchemas] = useState(readStoredSchemas);
  const [activeSchemaId, setActiveSchemaId] = useState(() =>
    readStoredActiveId(readStoredSchemas()),
  );

  // Save to localStorage whenever schemas or activeSchemaId change
  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(schemas));
    if (activeSchemaId) {
      localStorage.setItem(ACTIVE_ID_KEY, activeSchemaId);
    } else {
      localStorage.removeItem(ACTIVE_ID_KEY);
    }
  }, [schemas, activeSchemaId]);

  const generateId = useCallback(() => {
    const array = new Uint32Array(2);
    crypto.getRandomValues(array);
    return `schema-${Date.now()}-${array[0].toString(36)}${array[1].toString(36)}`;
  }, []);

  const addSchema = useCallback(
    (name = null, template = null) => {
      const newSchema = {
        id: generateId(),
        name: name || `Schema ${schemas.length + 1}`,
        content:
          template ||
          JSON.stringify(
            {
              $schema: "https://json-schema.org/draft/2020-12/schema",
              title: "NewSchema",
              type: "object",
              properties: {
                id: { type: "string" },
                name: { type: "string" },
              },
              required: ["id"],
            },
            null,
            2,
          ),
        lastModified: Date.now(),
        enabled: true, // NEW: Track whether schema is included in composition
      };
      setSchemas((prev) => [...prev, newSchema]);
      return newSchema;
    },
    [schemas.length, generateId],
  );

  const removeSchema = useCallback(
    (schemaId) => {
      setSchemas((prev) => {
        const filtered = prev.filter((s) => s.id !== schemaId);
        // If the active schema is removed, set to next available or null
        if (activeSchemaId === schemaId) {
          if (filtered.length > 0) {
            setActiveSchemaId(filtered[0].id);
          } else {
            setActiveSchemaId(null);
          }
        }
        return filtered;
      });
    },
    [activeSchemaId],
  );

  const updateSchema = useCallback((schemaId, content) => {
    setSchemas((prev) =>
      prev.map((s) =>
        s.id === schemaId ? { ...s, content, lastModified: Date.now() } : s,
      ),
    );
  }, []);

  const renameSchema = useCallback((schemaId, newName) => {
    setSchemas((prev) =>
      prev.map((s) => (s.id === schemaId ? { ...s, name: newName } : s)),
    );
  }, []);

  const reorderSchemas = useCallback((reorderedSchemas) => {
    setSchemas(reorderedSchemas);
  }, []);

  const duplicateSchema = useCallback(
    (schemaId) => {
      const schema = schemas.find((s) => s.id === schemaId);
      if (!schema) return;

      const newSchema = {
        ...schema,
        id: generateId(),
        name: `${schema.name} (Copy)`,
        lastModified: Date.now(),
      };
      setSchemas((prev) => [...prev, newSchema]);
      return newSchema;
    },
    [schemas, generateId],
  );

  const clearAll = useCallback(() => {
    if (window.confirm("Delete all schemas? This cannot be undone.")) {
      setSchemas([]);
      setActiveSchemaId(null);
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(ACTIVE_ID_KEY);
    }
  }, []);

  const toggleSchema = useCallback((schemaId) => {
    setSchemas((prev) =>
      prev.map((s) => (s.id === schemaId ? { ...s, enabled: !s.enabled } : s)),
    );
  }, []);

  return {
    schemas,
    activeSchemaId,
    setActiveSchemaId,
    addSchema,
    removeSchema,
    updateSchema,
    renameSchema,
    reorderSchemas,
    duplicateSchema,
    clearAll,
    toggleSchema,
  };
}
