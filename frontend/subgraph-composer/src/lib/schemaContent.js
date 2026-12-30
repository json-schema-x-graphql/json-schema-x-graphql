/* ============================================================
   Schema content normalization + parse-error diagnostics.

   A UTF-8 byte-order mark (U+FEFF) at the start of a schema file
   makes JSON.parse fail at line 1 column 1 — a classic outcome of
   files saved by Windows/Excel-style tooling and then pasted or
   imported. Leading/trailing whitespace fails the same way. Both
   are stripped before parsing so valid schemas convert; anything
   genuinely invalid gets an actionable message (with a content
   snippet) instead of a bare engine error.
   ============================================================ */

export const BOM = "\uFEFF";

export function stripBom(content) {
  return typeof content === "string" && content.charCodeAt(0) === 0xfeff
    ? content.slice(1)
    : content;
}

/** BOM-stripped, whitespace-trimmed schema content (safe for JSON.parse). */
export function normalizeSchemaContent(content) {
  return stripBom(content == null ? "" : String(content)).trim();
}

/**
 * Human-readable description of a schema-content parse failure.
 * Includes a snippet of the offending content so the failing schema
 * is identifiable when several schemas are composed at once.
 */
export function describeJsonParseError(error, content) {
  const raw = normalizeSchemaContent(content);
  if (!raw) return "Schema content is empty.";
  const head = raw.slice(0, 24);
  const snippet = JSON.stringify(head) + (raw.length > head.length ? "…" : "");
  return `${error.message} — content begins with ${snippet}`;
}