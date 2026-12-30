/**
 * Directive Filter Framework for GraphQL SDL generation.
 *
 * Configuration-driven filtering of GraphQL directives during SDL output,
 * supporting modes like "viewer-friendly" (strip all infrastructure
 * directives) and "exclude-draft" (omit draft/unstable directives).
 *
 * Mirrors the Rust implementation in `converters/rust/src/directive_filter.rs`.
 */
/** Classify a directive by its tier. */
export function classifyDirective(name) {
    const cleanName = name.startsWith("@") ? name.slice(1) : name;
    // GraphQL spec built-ins
    if (cleanName === "deprecated" ||
        cleanName === "skip" ||
        cleanName === "include" ||
        cleanName === "specifiedBy") {
        return "spec";
    }
    // Federation v2.x directives
    const federationDirectives = new Set([
        "key",
        "shareable",
        "external",
        "requires",
        "provides",
        "override",
        "inaccessible",
        "tag",
        "interfaceObject",
        "authenticated",
        "requiresScopes",
        "policy",
        "cost",
        "listSize",
        "link",
        "composeDirective",
        "context",
        "fromContext",
        "cacheTag",
    ]);
    if (federationDirectives.has(cleanName)) {
        return "federation";
    }
    // Production custom directives
    const customDirectives = new Set([
        "constraint",
        "cache",
        "authorize",
        "mask",
        "rateLimit",
    ]);
    if (customDirectives.has(cleanName)) {
        return "custom";
    }
    // Unknown → treat as custom
    return "custom";
}
/** Determine if a directive should be included given the active mode. */
export function shouldIncludeDirective(name, mode) {
    if (mode === "ALL") {
        return true;
    }
    if (mode === "VIEWER_FRIENDLY") {
        return classifyDirective(name) === "spec";
    }
    if (mode === "EXCLUDE_DRAFT") {
        return classifyDirective(name) !== "draft";
    }
    // Custom exclusion list
    if (typeof mode === "object" && "CUSTOM" in mode) {
        const cleanName = (name.startsWith("@") ? name.slice(1) : name).toLowerCase();
        return !mode.CUSTOM.some((d) => {
            const dName = (d.startsWith("@") ? d.slice(1) : d).toLowerCase();
            return dName === cleanName;
        });
    }
    return true;
}
/** Filter an array of directive strings based on the mode. */
export function filterDirectiveList(directives, mode) {
    return directives.filter((d) => {
        const name = d.trimStart().replace(/^@/, "").split(/[(\s]/).shift() ?? d;
        return shouldIncludeDirective(name, mode);
    });
}
/** Matches a single whitespace character, newline included. */
const WHITESPACE_CHAR = /\s/;
/**
 * Index at which the trailing run of whitespace (excluding a newline) in
 * `text` begins; `text.length` when there is none.
 *
 * Deliberately a backwards scan rather than `/[^\S\n]+$/`: the regex form is a
 * polynomial-ReDoS risk on untrusted input, which is why d25e217 replaced the
 * earlier `/\s+$/` with `trimEnd()`.
 */
function trailingWhitespaceStart(text) {
    let end = text.length;
    while (end > 0) {
        const ch = text[end - 1];
        if (ch === "\n" || !WHITESPACE_CHAR.test(ch)) {
            break;
        }
        end--;
    }
    return end;
}
function filterDirectives(input, mode) {
    if (mode === "ALL") {
        return input;
    }
    // Output is assembled as chunks so that dropping a line's trailing
    // whitespace stays O(1) amortized; re-trimming a growing string per line
    // made whole-SDL filtering quadratic.
    const chunks = [];
    let pendingWhitespace = "";
    let state = "normal";
    let escaped = false;
    let inDirective = false;
    let directiveBuffer = "";
    let parenDepth = 0;
    const push = (text) => {
        if (text.length === 0) {
            return;
        }
        const cut = trailingWhitespaceStart(text);
        if (cut > 0) {
            if (pendingWhitespace.length > 0) {
                chunks.push(pendingWhitespace);
                pendingWhitespace = "";
            }
            chunks.push(cut === text.length ? text : text.slice(0, cut));
        }
        if (cut < text.length) {
            pendingWhitespace += text.slice(cut);
        }
    };
    /** Emit a newline, discarding the trailing whitespace buffered for the line. */
    const pushNewline = () => {
        pendingWhitespace = "";
        chunks.push("\n");
    };
    const append = (text) => {
        if (inDirective) {
            directiveBuffer += text;
        }
        else {
            push(text);
        }
    };
    const finishDirective = () => {
        const name = directiveBuffer.replace(/^@/, "").split(/[(\s]/).shift() ??
            directiveBuffer;
        if (shouldIncludeDirective(name, mode)) {
            push(directiveBuffer);
        }
        inDirective = false;
        directiveBuffer = "";
        parenDepth = 0;
    };
    for (let i = 0; i < input.length; i++) {
        const ch = input[i];
        if (state === "comment") {
            if (ch === "\n") {
                state = "normal";
                if (inDirective) {
                    if (parenDepth === 0) {
                        finishDirective();
                        pushNewline();
                    }
                    else {
                        directiveBuffer += ch;
                    }
                }
                else {
                    pushNewline();
                }
            }
            else {
                append(ch);
            }
            continue;
        }
        if (state === "blockString") {
            if (ch === '"' && input.startsWith('"""', i)) {
                let backslashes = 0;
                let k = i - 1;
                while (k >= 0 && input[k] === "\\") {
                    backslashes++;
                    k--;
                }
                if (backslashes % 2 === 0) {
                    append('"""');
                    i += 2;
                    state = "normal";
                    continue;
                }
            }
            append(ch);
            continue;
        }
        if (state !== "normal") {
            append(ch);
            if (escaped) {
                escaped = false;
            }
            else if (ch === "\\") {
                escaped = true;
            }
            else if ((state === "singleQuotedString" && ch === "'") ||
                (state === "doubleQuotedString" && ch === '"')) {
                state = "normal";
            }
            continue;
        }
        if (ch === "\n") {
            if (inDirective) {
                if (parenDepth === 0) {
                    finishDirective();
                    pushNewline();
                }
                else {
                    directiveBuffer += ch;
                }
            }
            else {
                pushNewline();
            }
            continue;
        }
        if (ch === "#") {
            if (inDirective && parenDepth === 0) {
                finishDirective();
            }
            append(ch);
            state = "comment";
        }
        else if (ch === '"' && input.startsWith('"""', i)) {
            append('"""');
            i += 2;
            state = "blockString";
        }
        else if (ch === '"' || ch === "'") {
            append(ch);
            state = ch === '"' ? "doubleQuotedString" : "singleQuotedString";
            escaped = false;
        }
        else if (ch === "@" && !inDirective) {
            inDirective = true;
            directiveBuffer = ch;
        }
        else if (inDirective) {
            directiveBuffer += ch;
            if (ch === "(") {
                parenDepth++;
            }
            else if (ch === ")") {
                parenDepth--;
                if (parenDepth === 0) {
                    finishDirective();
                }
            }
            else if (parenDepth === 0 && WHITESPACE_CHAR.test(ch)) {
                const name = directiveBuffer.replace(/^@/, "").trim();
                if (shouldIncludeDirective(name, mode)) {
                    push(directiveBuffer);
                }
                inDirective = false;
                directiveBuffer = "";
                push(ch);
            }
        }
        else {
            push(ch);
        }
    }
    if (inDirective && directiveBuffer) {
        finishDirective();
    }
    if (state === "normal" || state === "comment") {
        pendingWhitespace = "";
    }
    else if (pendingWhitespace.length > 0) {
        chunks.push(pendingWhitespace);
        pendingWhitespace = "";
    }
    return chunks.join("");
}
/** Filter directive tokens from a single line of SDL output. */
export function filterLineDirectives(line, mode) {
    return filterDirectives(line, mode);
}
/** Apply directive filtering to an entire SDL string. */
export function filterSdlDirectives(sdl, mode) {
    return filterDirectives(sdl, mode);
}
export const FEDERATION_VERSION = "2.15";
export const FEDERATION_IMPORTS = [
    "@key",
    "@shareable",
    "@external",
    "@provides",
    "@requires",
    "@override",
    "@inaccessible",
    "@tag",
    "@interfaceObject",
    "@authenticated",
    "@requiresScopes",
    "@policy",
    "@cost",
    "@listSize",
];
/** Build the @link extend schema directive line. */
export function federationLinkDirective() {
    const imports = FEDERATION_IMPORTS.map((i) => `"${i}"`).join(", ");
    return `extend schema @link(url: "https://specs.apollo.dev/federation/v${FEDERATION_VERSION}", import: [${imports}])`;
}
/** Complete Federation v2.15 directive SDL definitions. */
export const FEDERATION_DIRECTIVES_SDL = `
scalar FieldSet
scalar link__Import
scalar ContextFieldValue

enum link__Purpose {
  """
  \`SECURITY\` features provide metadata necessary to securely resolve fields.
  """
  SECURITY

  """
  \`EXECUTION\` features provide metadata necessary for operation execution.
  """
  EXECUTION
}

directive @key(fields: FieldSet!, resolvable: Boolean = true) repeatable on OBJECT | INTERFACE
directive @requires(fields: FieldSet!) on FIELD_DEFINITION
directive @provides(fields: FieldSet!) on FIELD_DEFINITION
directive @external on FIELD_DEFINITION | OBJECT
directive @shareable repeatable on FIELD_DEFINITION | OBJECT
directive @link(url: String!, as: String, for: link__Purpose, import: [link__Import]) repeatable on SCHEMA
directive @tag(name: String!) repeatable on FIELD_DEFINITION | OBJECT | INTERFACE | UNION | ARGUMENT_DEFINITION | SCALAR | ENUM | ENUM_VALUE | INPUT_OBJECT | INPUT_FIELD_DEFINITION
directive @override(from: String!, label: String) on FIELD_DEFINITION
directive @inaccessible on FIELD_DEFINITION | OBJECT | INTERFACE | UNION | ARGUMENT_DEFINITION | SCALAR | ENUM | ENUM_VALUE | INPUT_OBJECT | INPUT_FIELD_DEFINITION
directive @interfaceObject on OBJECT
directive @composeDirective(name: String!) repeatable on SCHEMA
directive @authenticated on FIELD_DEFINITION | OBJECT | INTERFACE | SCALAR | ENUM
directive @requiresScopes(scopes: [[String!]!]!) on FIELD_DEFINITION | OBJECT | INTERFACE | SCALAR | ENUM
directive @policy(policies: [[String!]!]!) on FIELD_DEFINITION | OBJECT | INTERFACE | SCALAR | ENUM
directive @cost(weight: Int!) on ARGUMENT_DEFINITION | ENUM | FIELD_DEFINITION | INPUT_FIELD_DEFINITION | OBJECT | SCALAR
directive @listSize(assumedSize: Int, slicingArguments: [String!], sizedFields: [String!], requireOneSlicingArgument: Boolean = true) on FIELD_DEFINITION
directive @context(name: String!) repeatable on INTERFACE | OBJECT | UNION
directive @fromContext(field: ContextFieldValue) on ARGUMENT_DEFINITION
directive @cacheTag(format: String!) repeatable on OBJECT | FIELD_DEFINITION

# Custom validation and performance directives
directive @constraint(pattern: String, min: Int, max: Int, minLength: Int, maxLength: Int) on FIELD_DEFINITION | ARGUMENT_DEFINITION
directive @cache(ttl: Int, scope: String) on FIELD_DEFINITION | OBJECT
directive @authorize(requires: String, roles: [String], scopes: [String]) on FIELD_DEFINITION | OBJECT | INTERFACE
directive @mask(pattern: String, if: String, value: String, maskLevel: String, maskFor: [String]) on FIELD_DEFINITION
directive @rateLimit(limit: Int, window: String, roles: [String]) on FIELD_DEFINITION
`;
/** Check whether an SDL string already contains federation directive definitions. */
export function sdlHasFederationDirectives(sdl) {
    return (sdl.includes("directive @key") ||
        sdl.includes("directive @shareable") ||
        sdl.includes("directive @link"));
}
/** Inject federation directive definitions into an SDL string if missing. */
export function ensureFederationDirectives(sdl) {
    if (sdlHasFederationDirectives(sdl)) {
        return sdl;
    }
    // Remove any existing @link line to avoid conflicts
    const cleaned = sdl
        .split("\n")
        .filter((l) => !l.trim().startsWith("extend schema @link"))
        .join("\n");
    return `${FEDERATION_DIRECTIVES_SDL.trim()}\n${cleaned.trim()}`;
}
//# sourceMappingURL=directive-filter.js.map