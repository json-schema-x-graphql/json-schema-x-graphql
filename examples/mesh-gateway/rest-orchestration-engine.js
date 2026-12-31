"use strict";

// Declarative REST execution engine for `x-rest-binding` metadata
// (issue #174). Bindings are extracted at compile time into
// `compiled/rest-bindings.json` (see lib/artifacts.js); this engine only
// executes them. It deliberately supports GET only, `{args.*}` /
// `{representations.*}` placeholders, and dotted `responseMapping` paths —
// no expression evaluation, no JSONPath, no other HTTP methods.
//
// The HTTP client is injectable and axios-compatible: it is called with a
// single config object `{ method, url, headers, params, timeout, signal,
// maxContentLength, beforeRedirect }` and must resolve to
// `{ status, headers, data }`. Defaults to axios.

const axios = require("axios");

const PLACEHOLDER_PATTERN = /\{([^{}]*)\}/g;
const VALID_PLACEHOLDER = /^(args|representations)\.([_A-Za-z][_0-9A-Za-z]*)$/;
const DOTTED_FIELD_PATH = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/;

class RestBindingError extends Error {
  constructor(message, { statusCode = 502 } = {}) {
    super(message);
    this.name = "RestBindingError";
    this.statusCode = statusCode;
    // GraphQLError-compatible shape; messages never include upstream
    // bodies, URLs with query values, or request headers.
    this.extensions = { code: "BAD_GATEWAY" };
  }
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getHeader(headers, name) {
  if (!headers) return undefined;
  if (typeof headers.get === "function") {
    return headers.get(name) ?? headers.get(name.toLowerCase());
  }
  if (isPlainObject(headers)) {
    const key = Object.keys(headers).find(
      (candidate) => candidate.toLowerCase() === name.toLowerCase(),
    );
    return key === undefined ? undefined : headers[key];
  }
  return undefined;
}

const DEFAULT_TIMEOUT_MS = 10000;

// baseUrl is operator-committed config, but it is still parsed strictly:
// credentials (`https://good@evil/`), query strings, and fragments would
// let a binding silently target a different origin than it appears to.
function isSafeBaseUrl(value) {
  if (typeof value !== "string") return false;
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    (url.protocol === "http:" || url.protocol === "https:") &&
    url.username === "" &&
    url.password === "" &&
    url.search === "" &&
    url.hash === ""
  );
}

// encodeURIComponent leaves "." and ".." untouched; as a whole path
// segment they are dot-segments that URL parsing would resolve against
// the prefix, letting a caller argument climb out of the intended path.
function encodePathValue(text) {
  const encoded = encodeURIComponent(text);
  if (encoded === ".") return "%2E";
  if (encoded === "..") return "%2E%2E";
  return encoded;
}

function validateBinding(binding, label) {
  if (!isPlainObject(binding)) {
    throw new RestBindingError(`Invalid REST binding for ${label}: must be an object`);
  }
  if (binding.method !== "GET") {
    throw new RestBindingError(`Invalid REST binding for ${label}: method must be "GET"`);
  }
  if (!isSafeBaseUrl(binding.baseUrl)) {
    throw new RestBindingError(
      `Invalid REST binding for ${label}: baseUrl must be an http:// or https:// URL without credentials, query, or fragment`,
    );
  }
  if (typeof binding.path !== "string" || !binding.path.startsWith("/")) {
    throw new RestBindingError(`Invalid REST binding for ${label}: path must be a string starting with "/"`);
  }
  if (
    binding.timeoutMs !== undefined &&
    (!Number.isInteger(binding.timeoutMs) || binding.timeoutMs < 1)
  ) {
    throw new RestBindingError(`Invalid REST binding for ${label}: timeoutMs must be a positive integer`);
  }
  if (
    binding.maxResponseBytes !== undefined &&
    (!Number.isInteger(binding.maxResponseBytes) || binding.maxResponseBytes < 1)
  ) {
    throw new RestBindingError(`Invalid REST binding for ${label}: maxResponseBytes must be a positive integer`);
  }
  if (binding.responseMapping !== undefined) {
    if (!isPlainObject(binding.responseMapping)) {
      throw new RestBindingError(`Invalid REST binding for ${label}: responseMapping must be an object`);
    }
    for (const [field, restPath] of Object.entries(binding.responseMapping)) {
      if (typeof restPath !== "string" || !DOTTED_FIELD_PATH.test(restPath)) {
        throw new RestBindingError(
          `Invalid REST binding for ${label}: responseMapping.${field} must be a dot-separated field path`,
        );
      }
    }
  }
  for (const section of ["params", "headers"]) {
    const value = binding[section];
    if (value !== undefined && !isPlainObject(value)) {
      throw new RestBindingError(`Invalid REST binding for ${label}: ${section} must be an object`);
    }
    if (value) {
      for (const entry of Object.values(value)) {
        if (typeof entry !== "string") {
          throw new RestBindingError(`Invalid REST binding for ${label}: ${section} values must be strings`);
        }
      }
    }
  }
}

// Replace every {args.<name>} / {representations.<name>} placeholder.
// Path segments are percent-encoded; query values are left raw here and
// encoded when the URL is built. Missing values are an error, never a
// silent empty string.
function interpolate(template, { args, representations }, { encode }) {
  return template.replace(PLACEHOLDER_PATTERN, (whole, expr) => {
    const parsed = VALID_PLACEHOLDER.exec(expr);
    if (!parsed) {
      throw new RestBindingError(
        `Unsupported placeholder "{${expr}}": only {args.<name>} and {representations.<name>} are allowed`,
      );
    }
    const source = parsed[1] === "args" ? args : representations;
    const value = source ? source[parsed[2]] : undefined;
    if (value === undefined || value === null) {
      throw new RestBindingError(`Missing value for placeholder "{${parsed[1]}.${parsed[2]}}"`);
    }
    const text = String(value);
    return encode ? encodePathValue(text) : text;
  });
}

function resolveDottedPath(data, dottedPath) {
  let current = data;
  for (const segment of dottedPath.split(".")) {
    if (!isPlainObject(current) && !Array.isArray(current)) return undefined;
    current = current[segment];
  }
  return current;
}

function applyResponseMapping(data, responseMapping) {
  if (!responseMapping) return data;
  const mapOne = (item) => {
    if (!isPlainObject(item)) return item;
    const mapped = {};
    for (const [graphqlField, restPath] of Object.entries(responseMapping)) {
      const value = resolveDottedPath(item, restPath);
      if (value !== undefined) mapped[graphqlField] = value;
    }
    return mapped;
  };
  return Array.isArray(data) ? data.map(mapOne) : mapOne(data);
}

function responseByteSize(data) {
  if (typeof data === "string") return Buffer.byteLength(data, "utf8");
  return Buffer.byteLength(JSON.stringify(data) ?? "", "utf8");
}

function isTimeoutError(error) {
  if (!error || typeof error !== "object") return false;
  return (
    error.code === "ECONNABORTED" ||
    error.code === "ERR_CANCELED" ||
    error.name === "AbortError" ||
    error.name === "CanceledError" ||
    /timeout/i.test(String(error.message || ""))
  );
}

class RESTOrchestrationEngine {
  constructor(bindingsDocument, httpClient = axios) {
    if (!bindingsDocument || !isPlainObject(bindingsDocument.bindings)) {
      throw new RestBindingError("Invalid bindings document: expected { bindingsFormatVersion, bindings }");
    }
    if (bindingsDocument.bindingsFormatVersion !== "1.0") {
      throw new RestBindingError(
        `Unsupported bindingsFormatVersion "${bindingsDocument.bindingsFormatVersion}" (expected "1.0")`,
      );
    }
    this.bindings = bindingsDocument.bindings;
    this.httpClient = httpClient;
  }

  async execute(subgraphName, fieldKey, { args = {}, representations = {} } = {}) {
    const label = `${subgraphName}.${fieldKey}`;
    const binding = this.bindings[subgraphName]?.[fieldKey];
    if (!binding) {
      throw new RestBindingError(`No REST binding for ${label}`);
    }
    // Validate before any network activity so malformed bindings fail fast.
    validateBinding(binding, label);

    const context = { args, representations };
    const path = interpolate(binding.path, context, { encode: true });
    const params = {};
    for (const [key, template] of Object.entries(binding.params ?? {})) {
      params[key] = interpolate(template, context, { encode: false });
    }
    const url = `${binding.baseUrl.replace(/\/+$/, "")}${path}`;
    const headers = { ...(binding.headers ?? {}) };
    const baseOrigin = new URL(binding.baseUrl).origin;
    // A redirecting upstream must not bounce the gateway to a different
    // origin (e.g. an internal service); same-origin redirects still work.
    const beforeRedirect = (options) => {
      let targetOrigin;
      try {
        targetOrigin = options.href
          ? new URL(options.href).origin
          : new URL(
              `${options.protocol}//${options.hostname}${options.port ? `:${options.port}` : ""}`,
            ).origin;
      } catch {
        throw new Error("Blocked REST redirect with unparseable target");
      }
      if (targetOrigin !== baseOrigin) {
        throw new Error("Blocked cross-origin REST redirect");
      }
    };

    const timeoutMs = binding.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const controller = new AbortController();
    const signal = controller.signal;
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let response;
    try {
      response = await this.httpClient({
        method: "GET",
        url,
        params,
        headers,
        timeout: timeoutMs,
        signal,
        // Enforce the size cap while streaming (axios node adapter), not
        // only after the whole body has been buffered; the post-download
        // check below still applies to injectable clients.
        maxContentLength: binding.maxResponseBytes,
        beforeRedirect,
      });
    } catch (error) {
      if (isTimeoutError(error)) {
        throw new RestBindingError(`Upstream REST request timed out for ${label}`);
      }
      // Never surface upstream bodies, URLs, or headers.
      throw new RestBindingError(`Upstream REST request failed for ${label}`);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }

    const status = response?.status;
    if (typeof status === "number" && (status < 200 || status >= 300)) {
      throw new RestBindingError(`Upstream REST service returned status ${status} for ${label}`);
    }
    const contentType = getHeader(response?.headers, "content-type");
    if (
      contentType !== undefined &&
      !/application\/json|\+json/i.test(String(contentType))
    ) {
      throw new RestBindingError(`Upstream REST service returned a non-JSON response for ${label}`);
    }
    if (
      binding.maxResponseBytes !== undefined &&
      responseByteSize(response?.data) > binding.maxResponseBytes
    ) {
      throw new RestBindingError(`Upstream REST response exceeded maxResponseBytes for ${label}`);
    }

    return applyResponseMapping(response?.data, binding.responseMapping);
  }
}

module.exports = {
  RESTOrchestrationEngine,
  RestBindingError,
  applyResponseMapping,
  interpolate,
};
