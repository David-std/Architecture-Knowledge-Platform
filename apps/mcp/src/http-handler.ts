import type { IncomingMessage, ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const LOCAL_ORIGIN = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/u;

function answer(response: ServerResponse, status: number, code: string): void {
  if (response.headersSent) {
    response.end();
    return;
  }
  response.writeHead(status, {
    "content-type": "application/json",
    ...(status === 405 ? { allow: "POST" } : {}),
    ...(status === 401 ? { "www-authenticate": "Bearer" } : {}),
  });
  response.end(JSON.stringify({ code }));
}

/** Serves MCP at /mcp, without sessions: each request stands on its own. */
export function createMcpHttpHandler(options: {
  /** The server for the credential of a request; null when it is not valid. */
  serverFor: (token: string) => Promise<McpServer | null>;
  /** Origins of web pages that may call it, besides this computer's. */
  allowedOrigins?: readonly string[];
}): (request: IncomingMessage, response: ServerResponse) => Promise<void> {
  return async (request, response) => {
    const pathname = (request.url ?? "/").split("?")[0];
    if (pathname !== "/mcp") return answer(response, 404, "NOT_FOUND");
    if (request.method !== "POST")
      return answer(response, 405, "METHOD_NOT_ALLOWED");
    // A page of another site open in a browser must not reach this server
    // through the network of whoever is looking at it.
    const origin = request.headers.origin;
    if (
      origin &&
      !LOCAL_ORIGIN.test(origin) &&
      !options.allowedOrigins?.includes(origin)
    )
      return answer(response, 403, "ORIGIN_NOT_ALLOWED");
    const token = /^Bearer (\S{1,512})$/u.exec(
      request.headers.authorization ?? "",
    )?.[1];
    let server: McpServer | null;
    try {
      server = token ? await options.serverFor(token) : null;
    } catch {
      return answer(response, 503, "AKP_UNAVAILABLE");
    }
    if (!server) return answer(response, 401, "AUTHENTICATION_REQUIRED");
    const transport = new StreamableHTTPServerTransport({
      // Each call has one answer, and some tunnels hold back a stream.
      enableJsonResponse: true,
    });
    // Before handling it: a client that leaves early closes them too.
    response.on("close", () => {
      void transport.close();
      void server?.close();
    });
    try {
      await server.connect(transport as never);
      await transport.handleRequest(request, response);
    } catch (error) {
      console.error(
        JSON.stringify({
          service: "akp-mcp-http",
          code: "MCP_REQUEST_FAILED",
          error: error instanceof Error ? error.name : "unknown",
        }),
      );
      answer(response, 500, "MCP_REQUEST_FAILED");
    }
  };
}
