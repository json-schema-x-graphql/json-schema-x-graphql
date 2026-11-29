/**
 * Tests for the OpenTelemetry integration.
 *
 * The library must never claim the process-global tracing state on import:
 * a host application registers its own provider and keeps full ownership of
 * tracing. Capturing spans in-process is an explicit opt-in.
 */

import { ProxyTracerProvider, trace } from "@opentelemetry/api";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import {
  clearOtelSpans,
  getOtelSpans,
  initTelemetry,
  otelTracer,
  shutdownTelemetry,
} from "./otel";

type OtelModule = typeof import("./otel");

/**
 * The provider the global trace API currently delegates to.
 *
 * `trace.getTracerProvider()` always returns the API's proxy provider; the
 * provider that is actually installed is its delegate.
 */
function globalDelegate(): unknown {
  return (trace.getTracerProvider() as ProxyTracerProvider).getDelegate();
}

/**
 * Import the module in a fresh module registry and wait for its deferred
 * initialisation to settle, without registering anything globally.
 */
async function importIsolated(): Promise<OtelModule> {
  let isolated: OtelModule | undefined;
  jest.isolateModules(() => {
    isolated = require("./otel");
  });
  // `initTelemetry({ registerGlobally: false })` resolves once the optional
  // SDK has been loaded — i.e. once the import side effects have run.
  await (isolated as OtelModule).initTelemetry({ registerGlobally: false });
  return isolated as OtelModule;
}

describe("otel module import side effects", () => {
  beforeEach(() => {
    // Reset the global tracing state so every test starts from scratch.
    trace.disable();
    clearOtelSpans();
  });

  afterEach(() => {
    trace.disable();
  });

  it("does not claim the global tracer provider on import", async () => {
    await importIsolated();

    // The library must not have registered a provider — otherwise the host's
    // own registration would fail and its spans would be lost.
    expect(globalDelegate()).not.toBeInstanceOf(NodeTracerProvider);

    const hostProvider = new NodeTracerProvider();
    expect(trace.setGlobalTracerProvider(hostProvider)).toBe(true);
    expect(globalDelegate()).toBe(hostProvider);
  });

  it("leaves the global provider as the API's no-op default", async () => {
    await importIsolated();

    expect(globalDelegate()).not.toBeInstanceOf(NodeTracerProvider);
  });

  it("does not replace a provider the host registered before the import", async () => {
    const hostProvider = new NodeTracerProvider();
    expect(trace.setGlobalTracerProvider(hostProvider)).toBe(true);

    await importIsolated();

    expect(globalDelegate()).toBe(hostProvider);
  });
});

describe("otelTracer", () => {
  beforeEach(() => {
    trace.disable();
    clearOtelSpans();
  });

  afterEach(() => {
    trace.disable();
  });

  it("sends the library's spans to the host's provider", () => {
    const exporter = new InMemorySpanExporter();
    const hostProvider = new NodeTracerProvider({
      spanProcessors: [new SimpleSpanProcessor(exporter)],
    });
    trace.setGlobalTracerProvider(hostProvider);

    otelTracer.startActiveSpan("host-owned-span", (span) => {
      span.setAttribute("span.attribute", "value");
      span.end();
    });

    const spans = exporter.getFinishedSpans();
    expect(spans.map((span: any) => span.name)).toContain("host-owned-span");
    const span = spans.find((s: any) => s.name === "host-owned-span");
    expect(span?.attributes["span.attribute"]).toBe("value");
  });

  it("captures spans once telemetry is explicitly initialised", async () => {
    const exporter = await initTelemetry();
    expect(exporter).not.toBeNull();

    // The explicit opt-in installs the library's provider globally.
    expect(globalDelegate()).toBeInstanceOf(NodeTracerProvider);

    clearOtelSpans();
    otelTracer.startActiveSpan("opt-in-span", (span) => {
      span.setAttribute("span.attribute", "value");
      span.end();
    });

    const spans = getOtelSpans();
    expect(spans.length).toBeGreaterThan(0);
    const span = spans.find((s: any) => s.name === "opt-in-span");
    expect(span).toBeDefined();
    expect(span?.attributes["span.attribute"]).toBe("value");
  });

  it("records spans for a failing operation", async () => {
    await initTelemetry();
    clearOtelSpans();

    expect(() =>
      otelTracer.startActiveSpan("failing-span", (span) => {
        try {
          throw new Error("boom");
        } catch (error) {
          span.recordException(error as Error);
          span.setStatus({ code: 2, message: "boom" });
          throw error;
        } finally {
          span.end();
        }
      }),
    ).toThrow("boom");

    const spans = getOtelSpans();
    const span = spans.find((s: any) => s.name === "failing-span");
    expect(span).toBeDefined();
    expect(span?.status.code).toBe(2);
  });

  it("clears the captured spans", async () => {
    await initTelemetry();
    clearOtelSpans();

    otelTracer.startActiveSpan("cleared-span", (span) => {
      span.end();
    });
    expect(getOtelSpans().length).toBeGreaterThan(0);

    clearOtelSpans();
    expect(getOtelSpans()).toHaveLength(0);
  });

  it("releases the provider on shutdown", async () => {
    await initTelemetry();
    await shutdownTelemetry();

    // After the shutdown the library no longer owns the global provider.
    expect(globalDelegate()).not.toBeInstanceOf(NodeTracerProvider);
  });
});
