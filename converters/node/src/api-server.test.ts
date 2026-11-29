/**
 * Tests for the converter API server.
 *
 * The handler is exercised directly with mock request/response objects, so the
 * tests can control how the request body is split into chunks.
 */

import { EventEmitter } from "events";
import type http from "http";
import { handleConvert } from "./api-server";

interface CapturedResponse {
  body: string;
  headers: Record<string, string>;
}

/** A minimal stand-in for `http.IncomingMessage`. */
function createRequest(chunks: Buffer[]): http.IncomingMessage {
  const req = new EventEmitter() as unknown as http.IncomingMessage;
  req.destroy = () => req;

  // Deliver the chunks once the handler subscribed to the events.
  setImmediate(() => {
    for (const chunk of chunks) {
      req.emit("data", chunk);
    }
    req.emit("end");
  });

  return req;
}

/** A minimal stand-in for `http.ServerResponse`. */
function createResponse(): {
  res: http.ServerResponse;
  captured: CapturedResponse;
} {
  const captured: CapturedResponse = { body: "", headers: {} };
  const res = new EventEmitter() as unknown as http.ServerResponse;

  res.setHeader = (
    name: string,
    value: number | string | readonly string[],
  ) => {
    captured.headers[name.toLowerCase()] = String(value);
    return res;
  };
  res.end = (chunk?: unknown) => {
    if (typeof chunk === "string") {
      captured.body = chunk;
    }
    return res;
  };

  return { res, captured };
}

/** Drive the `/api/convert` handler with the given payload. */
async function convert(
  payload: unknown,
  chunks?: Buffer[],
): Promise<{ statusCode: number; response: CapturedResponse }> {
  const body = typeof payload === "string" ? payload : JSON.stringify(payload);
  const req = createRequest(chunks ?? [Buffer.from(body, "utf8")]);
  const { res, captured } = createResponse();

  await handleConvert(req, res);

  return { statusCode: res.statusCode, response: captured };
}

describe("POST /api/convert", () => {
  beforeEach(() => {
    // The handler is chatty — keep the test output readable.
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("graphql-to-json direction", () => {
    it("returns the JSON Schema as plain text", async () => {
      const { statusCode, response } = await convert({
        direction: "graphql-to-json",
        input: "type User { id: ID! name: String }",
      });

      expect(statusCode).toBe(200);
      const result = JSON.parse(response.body);
      expect(result.success).toBe(true);

      // The output is the JSON Schema itself: a single `JSON.parse` is enough,
      // it does not yield another JSON string that would need a second parse.
      const schema = JSON.parse(result.output);
      expect(typeof schema).toBe("object");
      expect(typeof schema).not.toBe("string");
      expect(schema.$schema).toContain("json-schema.org");
      expect(schema.type).toBe("object");
      expect(Object.keys(schema.properties)).toEqual(
        expect.arrayContaining(["id", "name"]),
      );
    });

    it("does not double-encode the output", async () => {
      const { response } = await convert({
        direction: "graphql-to-json",
        input: "type User { id: ID! }",
      });

      const result = JSON.parse(response.body);
      expect(result.output.startsWith("{")).toBe(true);
      expect(result.output).not.toContain('\\"');
    });
  });

  describe("json-to-graphql direction", () => {
    it("returns plain SDL text", async () => {
      const { statusCode, response } = await convert({
        direction: "json-to-graphql",
        input: {
          type: "object",
          "x-graphql-type-name": "Root",
          properties: { id: { type: "string" } },
        },
      });

      expect(statusCode).toBe(200);
      const result = JSON.parse(response.body);
      expect(result.success).toBe(true);
      expect(result.output).toContain("type Root");
      expect(result.output).toContain("id: String");
    });
  });

  describe("request body decoding", () => {
    const multibyteCases = [
      { name: "a two-byte code point", text: "héllo", marker: "é" },
      { name: "a three-byte code point", text: "世界", marker: "世" },
    ];

    it.each(multibyteCases)(
      "decodes $name that is split across a chunk boundary",
      async ({ text, marker }) => {
        const payload = JSON.stringify({
          direction: "json-to-graphql",
          input: {
            type: "object",
            "x-graphql-type-name": "Root",
            properties: {
              field: { type: "string", description: text },
            },
          },
        });

        const bytes = Buffer.from(payload, "utf8");
        const markerIndex = bytes.indexOf(Buffer.from(marker, "utf8"));
        expect(markerIndex).toBeGreaterThan(0);

        // Split the buffer in the middle of the multi-byte code point.
        const chunks = [
          bytes.subarray(0, markerIndex + 1),
          bytes.subarray(markerIndex + 1),
        ];

        const { statusCode, response } = await convert(payload, chunks);

        expect(statusCode).toBe(200);
        const result = JSON.parse(response.body);
        expect(result.success).toBe(true);
        // The description is intact — no replacement characters.
        expect(result.output).toContain(text);
        expect(result.output).not.toContain("�");
      },
    );

    it("rejects a body that exceeds the size limit in bytes", async () => {
      // 600k two-byte characters: below the 1 MB limit when counted in
      // characters, above it when counted in bytes.
      const payload = JSON.stringify({
        direction: "json-to-graphql",
        input: {
          type: "object",
          description: "é".repeat(600_000),
        },
      });

      const { statusCode, response } = await convert(payload);

      expect(statusCode).toBe(413);
      expect(JSON.parse(response.body).success).toBe(false);
    });

    it("reports invalid JSON", async () => {
      const { statusCode, response } = await convert("{not json");

      expect(statusCode).toBe(400);
      const result = JSON.parse(response.body);
      expect(result.success).toBe(false);
      expect(result.error).toContain("Invalid JSON");
    });
  });
});
