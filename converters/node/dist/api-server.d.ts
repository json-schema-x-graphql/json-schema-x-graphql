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
/**
 * Handle conversion request
 */
export declare function handleConvert(req: http.IncomingMessage, res: http.ServerResponse): Promise<void>;
/**
 * Create the HTTP server
 */
export declare function createServer(): http.Server;
/**
 * Start the API server and wire up the graceful shutdown handlers.
 */
export declare function startServer(port?: number, host?: string): http.Server;
