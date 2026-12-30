# `x-rest-binding` — Declarative REST-to-GraphQL Operation Bindings

`x-rest-binding` declares, inside `x-graphql-operations`, how a single
GraphQL operation is executed against a REST endpoint. It is metadata only:
both converter engines preserve it without changing generated SDL, and it is
extracted at compile time into `compiled/rest-bindings.json` for execution
by `RESTOrchestrationEngine`.

## Placement

Nested under an operation field in `x-graphql-operations`:

```json
"x-graphql-operations": {
  "queries": {
    "geocode": {
      "type": "[GeocodedLocation!]",
      "args": { "q": { "type": "String!" } },
      "x-rest-binding": {
        "method": "GET",
        "path": "/search",
        "params": { "q": "{args.q}", "format": "json", "limit": "5" },
        "responseMapping": {
          "latitude": "lat",
          "longitude": "lon",
          "name": "name",
          "displayName": "display_name"
        },
        "timeoutMs": 5000,
        "maxResponseBytes": 1048576
      }
    }
  }
}
```

## Fields

| Field              | Required | Meaning                                                                                                                                      |
| ------------------ | -------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `method`           | yes      | HTTP method. v1 supports `"GET"` only.                                                                                                       |
| `path`             | yes      | Path starting with `/`; may contain `{args.<name>}` / `{representations.<name>}` placeholders.                                               |
| `baseUrl`          | no       | Overrides the endpoint config `baseUrl` default. Must be `http://` or `https://`, without credentials, query, or fragment.                                                            |
| `params`           | no       | Query parameters: literal strings or placeholders. `{args.*}` placeholders must name a declared operation argument.                          |
| `headers`          | no       | Static request headers. `User-Agent` defaults from the endpoint config when unset.                                                           |
| `responseMapping`  | no       | GraphQL field name to dot-separated REST JSON path (e.g. `"display_name"`, `"address.city"`). When present, only mapped fields are returned. |
| `timeoutMs`        | no       | Positive integer request timeout in milliseconds. Defaults to 10000 ms in the engine when omitted.                                                                                            |
| `maxResponseBytes` | no       | Positive integer cap on the response body size in bytes. Enforced while streaming when the HTTP client supports it (axios `maxContentLength`), and re-checked after download.                                                                                     |

Unknown properties are rejected. The contract is defined by
`$defs.restBinding` in `schema/x-graphql-extensions.schema.json` and
validated by `validateRestBinding` in
`converters/node/src/x-graphql-validator.ts` and by the compile-time
extractor in `examples/mesh-gateway/lib/artifacts.js`.

## Execution semantics

`RESTOrchestrationEngine` (`examples/mesh-gateway/rest-orchestration-engine.js`):

- Path placeholders are percent-encoded with `encodeURIComponent`
  (whole-segment `.`/`..` values are additionally dot-encoded so they
  cannot resolve against the path prefix); query values are encoded via
  URL query encoding.
- Redirects are pinned to the `baseUrl` origin: a cross-origin redirect
  target is blocked, same-origin redirects still work.
- Only `GET` requests are made. Non-2xx statuses, non-JSON content types,
  oversize bodies, timeouts, and missing placeholder values all reject with
  a sanitized error that never exposes upstream bodies, request URLs, or
  headers.
- Bindings are validated before any network activity, so malformed bindings
  fail fast.

## Compile-time artifact

`pnpm run compile-schemas` writes deterministic
`examples/mesh-gateway/compiled/rest-bindings.json`:

```json
{
  "bindingsFormatVersion": "1.0",
  "bindings": {
    "NominatimGeocoding": {
      "query.geocode": {
        "method": "GET",
        "baseUrl": "https://nominatim.openstreetmap.org",
        "path": "/search",
        "params": { "q": "{args.q}", "format": "json", "limit": "5" },
        "headers": { "User-Agent": "json-schema-x-graphql-gateway-demo" },
        "responseMapping": {
          "latitude": "lat",
          "longitude": "lon",
          "name": "name",
          "displayName": "display_name"
        },
        "timeoutMs": 5000,
        "maxResponseBytes": 1048576
      }
    }
  }
}
```

`manifest.json` records `artifacts[].bindingsPath` (non-null only for
endpoints with bindings) and `bindingsSha256`; `loadCompiledArtifacts`
verifies both and fails fast on missing, corrupt, or stale bindings.

## Scope limits (v1)

- `GET` queries only; entity (`__resolveReference`) bindings are not
  executed yet. Mutation/subscription bindings are extracted into the
  sidecar, but no resolver executes them yet.
- Dotted `responseMapping` paths only — no JSONPath, computed fields, or
  template evaluation.
- SDL to JSON Schema reconstruction does not recover `x-graphql-operations`
  (or bindings) from SDL; round-trip fidelity is source-schema to sidecar.
