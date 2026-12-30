import { trace } from "@opentelemetry/api";

let memoryExporter = null;

// Only initialize heavy OpenTelemetry SDK when not running in Jest / test environment
if (
  typeof window !== "undefined" &&
  (typeof process === "undefined" ||
    !process.env ||
    process.env.NODE_ENV !== "test")
) {
  Promise.all([
    import("@opentelemetry/sdk-trace-web"),
    import("@opentelemetry/sdk-trace-base"),
    import("@opentelemetry/context-zone"),
    import("@opentelemetry/resources"),
    import("@opentelemetry/semantic-conventions"),
  ])
    .then(
      ([
        { WebTracerProvider },
        { SimpleSpanProcessor, InMemorySpanExporter, ConsoleSpanExporter },
        { ZoneContextManager },
        { resourceFromAttributes, defaultResource },
        { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION },
      ]) => {
        const customResource = resourceFromAttributes({
          [ATTR_SERVICE_NAME]: "subgraph-composer",
          [ATTR_SERVICE_VERSION]: "0.1.0",
          "app.environment": "development",
        });
        const resource = defaultResource().merge(customResource);

        // OTel SDK 2.x registers span processors via the constructor's
        // `spanProcessors` option; the old provider.addSpanProcessor() API
        // no longer exists.
        memoryExporter = new InMemorySpanExporter();
        const provider = new WebTracerProvider({
          resource,
          spanProcessors: [
            new SimpleSpanProcessor(memoryExporter),
            new SimpleSpanProcessor(new ConsoleSpanExporter()),
          ],
        });

        provider.register({
          contextManager: new ZoneContextManager(),
        });
      },
    )
    .catch((err) => {
      console.warn("Failed to initialize OpenTelemetry Web Provider:", err);
    });
}

export const otelTracer = trace.getTracer("subgraph-composer");

export function getOtelSpans() {
  return memoryExporter ? memoryExporter.getFinishedSpans() : [];
}

export function clearOtelSpans() {
  if (memoryExporter) {
    memoryExporter.reset();
  }
}
