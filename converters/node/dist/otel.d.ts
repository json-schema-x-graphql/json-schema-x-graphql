/**
 * OpenTelemetry tracing integration for json-schema-x-graphql.
 *
 * The SDK packages (`@opentelemetry/sdk-trace-node`, `@opentelemetry/sdk-trace-base`)
 * are loaded lazily via dynamic `import()` so they are NOT included in browser/WASM
 * bundles — they are only loaded at runtime in Node environments where they are installed.
 *
 * This makes `@opentelemetry/api` the only required runtime dependency; the SDK
 * packages become truly optional and can be omitted from installations that don't
 * need tracing instrumentation.
 *
 * ## Global tracing state
 *
 * Importing this module has **no** side effect on global tracing state: no tracer
 * provider, context manager or propagator is registered on import. The exported
 * {@link otelTracer} creates its spans through the *global* provider, so a host
 * application keeps full ownership of tracing — its provider receives the
 * library's spans and exports them through its own pipeline. When the host has
 * not registered a provider, the global provider is the no-op default defined by
 * the OpenTelemetry API.
 *
 * ## Capturing spans in-process
 *
 * The library keeps a **private** provider — it is never registered globally — that
 * records the spans of the library into an in-memory exporter. Those spans are
 * exposed through {@link getOtelSpans} / {@link clearOtelSpans}, which is what the
 * test-suite asserts on. The private provider is only used while the host has no
 * provider of its own, so a host application never pays for (or leaks) the
 * library's in-memory buffer.
 *
 * {@link initTelemetry} is the explicit opt-in for hosts that want the library to
 * own tracing: it registers the library's provider as the global one and returns
 * the in-memory exporter that backs {@link getOtelSpans}.
 */
import { type Tracer } from "@opentelemetry/api";
/**
 * The slice of the SDK's in-memory exporter this module relies on. Keeping the
 * dependency structural means the optional SDK is not part of the public types.
 */
export interface SpanExporter {
    getFinishedSpans(): any[];
    reset(): void;
}
/**
 * The OTel tracer — always available, backed by the global provider.
 *
 * Importing this module does not register a provider: the tracer resolves
 * through whatever provider the host installed (a no-op when there is none).
 */
export declare const otelTracer: Tracer;
/** Options for {@link initTelemetry}. */
export interface TelemetryOptions {
    /**
     * Register the library's provider as the *global* provider (default
     * `true`). Only the trace API is touched — the context manager and the
     * propagator stay under the host's control.
     */
    registerGlobally?: boolean;
}
/**
 * Explicit opt-in: install the library's tracer provider.
 *
 * Call this when the host wants the library to own tracing. The provider is
 * registered as the global one (unless `registerGlobally` is `false`), which
 * means the host's own provider — if any — must be registered *before* this
 * call.
 *
 * @returns the in-memory exporter backing {@link getOtelSpans}, or `null` when
 * the optional OpenTelemetry SDK is not installed.
 */
export declare function initTelemetry(options?: TelemetryOptions): Promise<SpanExporter | null>;
/**
 * Release the library's tracer provider.
 *
 * Uninstalls the global provider when the library owns it and shuts the
 * private provider down. Mainly useful to isolate tests.
 */
export declare function shutdownTelemetry(): Promise<void>;
/**
 * Helper to get accumulated traces during test execution.
 * Returns an empty array if the SDK is not installed or not yet initialised.
 */
export declare function getOtelSpans(): any[];
/**
 * Helper to clear accumulated traces between test cases.
 * No-op if the SDK is not installed.
 */
export declare function clearOtelSpans(): void;
