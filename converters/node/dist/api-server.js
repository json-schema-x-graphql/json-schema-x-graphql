/**
 * Simple API server for JSON Schema ↔ GraphQL converter
 *
 * This provides a REST endpoint for the frontend to call the Node.js converter.
 *
 * The module is import-safe: importing it does not bind a port. The server is
 * only started when the module is executed as a program (`tsx src/api-server.ts`
 * or `node dist/api-server.js`).
 */
import http from "http";
import { StringDecoder } from "node:string_decoder";
import { jsonSchemaToGraphQL, graphqlToJsonSchema } from "./converter.js";
const PORT = process.env.PORT ? parseInt(process.env.PORT) : 3004;
const HOST = process.env.HOST || "localhost";
const MAX_BODY_BYTES = 1 * 1024 * 1024; // 1 MB — safeguard against oversized payloads
/**
 * Parse JSON from request body
 *
 * The body is decoded with a streaming `StringDecoder`: a multi-byte UTF-8
 * code point may be split across two chunks, and decoding every chunk on its
 * own would turn the split bytes into replacement characters (U+FFFD).
 */
function parseRequestBody(req) {
    return new Promise((resolve, reject) => {
        const decoder = new StringDecoder("utf8");
        let body = "";
        let size = 0;
        req.on("data", (chunk) => {
            // The size limit is expressed in bytes, so the raw chunk length is used.
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
                req.destroy();
                reject(new Error("Request body exceeds maximum allowed size (1 MB)"));
                return;
            }
            body += decoder.write(chunk);
        });
        req.on("end", () => {
            body += decoder.end();
            resolve(body);
        });
        req.on("error", reject);
    });
}
/**
 * Send JSON response
 */
function sendJson(res, statusCode, data) {
    res.statusCode = statusCode;
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.end(JSON.stringify(data, null, 2));
}
/**
 * Handle conversion request
 */
export async function handleConvert(req, res) {
    const startTime = performance.now();
    try {
        // Parse request body
        let bodyStr;
        try {
            bodyStr = await parseRequestBody(req);
        }
        catch (sizeError) {
            const msg = sizeError instanceof Error ? sizeError.message : "Body read error";
            const isTooBig = msg.includes("maximum allowed size");
            sendJson(res, isTooBig ? 413 : 400, { success: false, error: msg });
            return;
        }
        let request;
        try {
            request = JSON.parse(bodyStr);
        }
        catch (error) {
            console.error("❌ JSON parse error:", error);
            sendJson(res, 400, {
                success: false,
                error: "Invalid JSON in request body",
                details: {
                    context: error instanceof Error ? error.message : "Parse error",
                },
            });
            return;
        }
        // Validate request
        if (!request.direction || !request.input) {
            sendJson(res, 400, {
                success: false,
                error: "Missing required fields: direction and input",
            });
            return;
        }
        // Perform conversion
        let output;
        const convertStart = performance.now();
        if (request.direction === "json-to-graphql") {
            console.log("🔄 Converting JSON Schema to GraphQL...");
            // Convert JSON Schema to GraphQL
            const schema = typeof request.input === "string"
                ? JSON.parse(request.input)
                : request.input;
            console.log("📋 Schema to convert:", JSON.stringify(schema).substring(0, 200));
            try {
                output = jsonSchemaToGraphQL(schema, request.options);
                console.log("✓ Conversion successful, output length:", output.length);
            }
            catch (convError) {
                console.error("❌ Conversion failed:", convError);
                throw convError;
            }
        }
        else if (request.direction === "graphql-to-json") {
            // Convert GraphQL to JSON Schema
            const sdl = typeof request.input === "string"
                ? request.input
                : JSON.stringify(request.input);
            // `graphqlToJsonSchema` already returns the JSON Schema as a JSON
            // *string*. Serialising it again would hand the client a quoted and
            // escaped JSON literal instead of the schema text.
            output = graphqlToJsonSchema(sdl, request.options);
        }
        else {
            sendJson(res, 400, {
                success: false,
                error: `Unknown direction: ${request.direction}`,
            });
            return;
        }
        const convertEnd = performance.now();
        const totalTime = performance.now() - startTime;
        // Send success response
        sendJson(res, 200, {
            success: true,
            output,
            timing: {
                convert: convertEnd - convertStart,
                total: totalTime,
            },
        });
    }
    catch (error) {
        console.error("💥 Conversion error:", error);
        console.error("Stack trace:", error instanceof Error ? error.stack : "No stack");
        console.error("Error type:", error?.constructor?.name);
        sendJson(res, 500, {
            success: false,
            error: error instanceof Error ? error.message : "Unknown error",
        });
    }
}
/**
 * Create the HTTP server
 */
export function createServer() {
    return http.createServer((req, res) => {
        // CORS preflight
        if (req.method === "OPTIONS") {
            res.statusCode = 204;
            res.setHeader("Access-Control-Allow-Origin", "*");
            res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
            res.setHeader("Access-Control-Allow-Headers", "Content-Type");
            res.end();
            return;
        }
        // Health check
        if (req.url === "/health" || req.url === "/") {
            res.statusCode = 200;
            res.setHeader("Content-Type", "application/json");
            res.setHeader("Access-Control-Allow-Origin", "*");
            res.end(JSON.stringify({
                status: "ok",
                service: "json-schema-x-graphql-converter",
                version: "2.0.0",
            }));
            return;
        }
        // Conversion endpoint
        if (req.url === "/api/convert" && req.method === "POST") {
            handleConvert(req, res).catch((error) => {
                console.error("Unexpected error:", error);
                sendJson(res, 500, {
                    success: false,
                    error: "Internal server error",
                });
            });
            return;
        }
        // 404
        res.statusCode = 404;
        res.setHeader("Content-Type", "application/json");
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.end(JSON.stringify({
            error: "Not found",
            path: req.url,
        }));
    });
}
/**
 * Start the API server and wire up the graceful shutdown handlers.
 */
export function startServer(port = PORT, host = HOST) {
    const server = createServer();
    server.listen(port, host, () => {
        console.log(`🚀 Converter API server running at http://${host}:${port}`);
        console.log(`📡 Endpoint: POST http://${host}:${port}/api/convert`);
        console.log(`💚 Health check: GET http://${host}:${port}/health`);
    });
    const shutdown = (signal) => {
        console.log(signal === "SIGINT"
            ? "\nSIGINT received, shutting down gracefully..."
            : `${signal} received, shutting down gracefully...`);
        server.close(() => {
            console.log("Server closed");
            process.exit(0);
        });
    };
    process.on("SIGTERM", () => shutdown("SIGTERM"));
    process.on("SIGINT", () => shutdown("SIGINT"));
    return server;
}
/**
 * Whether this module was executed as a program.
 *
 * `import.meta.url` cannot be used for the check: the module is also compiled
 * to CommonJS for the test-runner, where the meta-property does not exist.
 */
function isProgramEntryPoint() {
    const entry = process.argv[1];
    if (!entry) {
        return false;
    }
    const fileName = entry.replace(/\\/g, "/").split("/").pop() ?? "";
    return /^api-server\.(?:[cm]?js|[cm]?ts)$/.test(fileName);
}
// Only bind a port when the module is run as a program — importing it (e.g.
// from the test-suite) must not start a server.
if (isProgramEntryPoint()) {
    startServer();
}
//# sourceMappingURL=api-server.js.map