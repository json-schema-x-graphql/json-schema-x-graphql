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
import {
  context as contextApi,
  INVALID_SPAN_CONTEXT,
  isSpanContextValid,
  trace,
  type Context,
  type Exception,
  type Link,
  type Span,
  type SpanAttributeValue,
  type SpanAttributes,
  type SpanContext,
  type SpanOptions,
  type SpanStatus,
  type TimeInput,
  type Tracer,
  type TracerProvider,
} from "@opentelemetry/api";

/** Name of the tracer the library uses. */
const TRACER_NAME = "json-schema-x-graphql";

/**
 * The slice of the SDK's in-memory exporter this module relies on. Keeping the
 * dependency structural means the optional SDK is not part of the public types.
 */
export interface SpanExporter {
  getFinishedSpans(): any[];
  reset(): void;
}

let memoryExporter: SpanExporter | null = null;
let privateProvider: TracerProvider | null = null;
let privateTracer: Tracer | null = null;
let sdkLoad: Promise<void> | null = null;
let ownsGlobalProvider = false;

function isNodeRuntime(): boolean {
  return (
    typeof (globalThis as any).window === "undefined" &&
    typeof process !== "undefined" &&
    !!process.versions?.node
  );
}

/**
 * Load the optional OTel SDK and create the library's *private* provider.
 *
 * The provider is deliberately **not** registered globally: doing so would claim
 * process-global tracing ownership for every consumer of this library. See
 * {@link initTelemetry} for the explicit opt-in.
 */
function loadSdk(): Promise<void> {
  if (!sdkLoad) {
    sdkLoad = (async () => {
      if (!isNodeRuntime()) {
        return; // Not a Node environment — the SDK is not available anyway.
      }

      try {
        const [
          { NodeTracerProvider },
          { SimpleSpanProcessor, InMemorySpanExporter },
        ] = await Promise.all([
          import("@opentelemetry/sdk-trace-node"),
          import("@opentelemetry/sdk-trace-base"),
        ]);

        const exporter = new InMemorySpanExporter();
        const provider = new NodeTracerProvider({
          spanProcessors: [new SimpleSpanProcessor(exporter)],
        });

        memoryExporter = exporter;
        privateProvider = provider;
        privateTracer = provider.getTracer(TRACER_NAME);
      } catch {
        // SDK packages are not installed — tracing degrades gracefully to no-ops.
      }
    })();
  }
  return sdkLoad;
}

/**
 * A span that forwards every mutation to the underlying spans, so that the
 * library's spans reach the host's provider *and* the library's in-memory
 * exporter.
 */
class CompositeSpan implements Span {
  constructor(private readonly spans: Span[]) {}

  spanContext(): SpanContext {
    for (const span of this.spans) {
      const spanContext = span.spanContext();
      if (isSpanContextValid(spanContext)) {
        return spanContext;
      }
    }
    return this.spans[0]?.spanContext() ?? INVALID_SPAN_CONTEXT;
  }

  setAttribute(key: string, value: SpanAttributeValue): this {
    for (const span of this.spans) {
      span.setAttribute(key, value);
    }
    return this;
  }

  setAttributes(attributes: SpanAttributes): this {
    for (const span of this.spans) {
      span.setAttributes(attributes);
    }
    return this;
  }

  addEvent(
    name: string,
    attributesOrStartTime?: SpanAttributes | TimeInput,
    startTime?: TimeInput,
  ): this {
    for (const span of this.spans) {
      span.addEvent(name, attributesOrStartTime, startTime);
    }
    return this;
  }

  addLink(link: Link): this {
    for (const span of this.spans) {
      span.addLink(link);
    }
    return this;
  }

  addLinks(links: Link[]): this {
    for (const span of this.spans) {
      span.addLinks(links);
    }
    return this;
  }

  updateName(name: string): this {
    for (const span of this.spans) {
      span.updateName(name);
    }
    return this;
  }

  end(endTime?: TimeInput): void {
    for (const span of this.spans) {
      span.end(endTime);
    }
  }

  isRecording(): boolean {
    return this.spans.some((span) => span.isRecording());
  }

  recordException(exception: Exception, time?: TimeInput): void {
    for (const span of this.spans) {
      span.recordException(exception, time);
    }
  }

  setStatus(status: SpanStatus): this {
    for (const span of this.spans) {
      span.setStatus(status);
    }
    return this;
  }
}

/**
 * The tracer used by the converter.
 *
 * Spans are always created through the global provider — the host's provider, or
 * the API's no-op default. When that span is not recorded (i.e. the host has no
 * provider of its own) the library's private provider records it as well, so the
 * span can be inspected with {@link getOtelSpans}.
 */
class LibraryTracer implements Tracer {
  startSpan(name: string, options?: SpanOptions, context?: Context): Span {
    const spans: Span[] = [];

    // The host's provider — a no-op span when the host registered none.
    const hostSpan = trace
      .getTracer(TRACER_NAME)
      .startSpan(name, options, context);
    spans.push(hostSpan);

    // The library's private provider — only used while the host has no
    // provider, so the host never pays for the library's in-memory buffer.
    if (privateTracer && !hostSpan.isRecording()) {
      spans.push(privateTracer.startSpan(name, options, context));
    }

    return new CompositeSpan(spans);
  }

  startActiveSpan<F extends (span: Span) => ReturnType<F>>(
    name: string,
    optionsOrFn?: SpanOptions | F,
    contextOrFn?: Context | F,
    maybeFn?: F,
  ): ReturnType<F> {
    let options: SpanOptions | undefined;
    let context: Context | undefined;
    let fn: F;

    if (typeof optionsOrFn === "function") {
      fn = optionsOrFn;
    } else {
      options = optionsOrFn;
      if (typeof contextOrFn === "function") {
        fn = contextOrFn;
      } else {
        context = contextOrFn;
        fn = maybeFn as F;
      }
    }

    if (typeof fn !== "function") {
      return undefined as ReturnType<F>;
    }

    const span = this.startSpan(name, options, context);
    const activeContext = trace.setSpan(context ?? contextApi.active(), span);
    return contextApi.with(activeContext, fn, undefined, span);
  }
}

/**
 * The OTel tracer — always available, backed by the global provider.
 *
 * Importing this module does not register a provider: the tracer resolves
 * through whatever provider the host installed (a no-op when there is none).
 */
export const otelTracer: Tracer = new LibraryTracer();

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
export async function initTelemetry(
  options: TelemetryOptions = {},
): Promise<SpanExporter | null> {
  await loadSdk();

  if (!privateProvider) {
    return null; // The optional OTel SDK is not installed.
  }

  if (options.registerGlobally !== false) {
    // `setGlobalTracerProvider` returns false when a provider is already
    // registered — the host keeps ownership of tracing in that case.
    ownsGlobalProvider =
      trace.setGlobalTracerProvider(privateProvider) || ownsGlobalProvider;
  }

  return memoryExporter;
}

/**
 * Release the library's tracer provider.
 *
 * Uninstalls the global provider when the library owns it and shuts the
 * private provider down. Mainly useful to isolate tests.
 */
export async function shutdownTelemetry(): Promise<void> {
  if (ownsGlobalProvider) {
    trace.disable();
    ownsGlobalProvider = false;
  }

  const provider = privateProvider as
    (TracerProvider & { shutdown?: () => Promise<void> }) | null;
  privateProvider = null;
  privateTracer = null;
  memoryExporter = null;
  sdkLoad = null;

  if (typeof provider?.shutdown === "function") {
    await provider.shutdown();
  }
}

/**
 * Helper to get accumulated traces during test execution.
 * Returns an empty array if the SDK is not installed or not yet initialised.
 */
export function getOtelSpans(): any[] {
  return memoryExporter ? memoryExporter.getFinishedSpans() : [];
}

/**
 * Helper to clear accumulated traces between test cases.
 * No-op if the SDK is not installed.
 */
export function clearOtelSpans(): void {
  if (memoryExporter) {
    memoryExporter.reset();
  }
}

// Load the optional SDK in the background so that the private provider is
// ready by the time the first conversion runs. This does not touch the global
// tracing state — the provider stays private to this module.
void loadSdk();
