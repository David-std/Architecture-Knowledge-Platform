import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const LOCAL_ORIGIN = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/u;

const digest = (value: string) => createHash("sha256").update(value).digest();
const same = (left: string, right: string) =>
  timingSafeEqual(digest(left), digest(right));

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
  token: string;
  createServer: () => McpServer;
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
    if (!same(request.headers.authorization ?? "", `Bearer ${options.token}`))
      return answer(response, 401, "AUTHENTICATION_REQUIRED");
    const server = options.createServer();
    const transport = new StreamableHTTPServerTransport();
    // Before handling it: a client that leaves early closes them too.
    response.on("close", () => {
      void transport.close();
      void server.close();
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
