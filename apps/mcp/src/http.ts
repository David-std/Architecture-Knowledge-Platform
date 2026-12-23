import { createServer } from "node:http";
import { createMcpHttpHandler } from "./http-handler.js";
import { loadMcpRuntimeConfig } from "./runtime-config.js";
import { createMcpServer } from "./server.js";

const { port, allowedOrigins } = loadMcpRuntimeConfig();
const token = process.env.AKP_API_TOKEN;
if (!token) throw new Error("AKP_API_TOKEN is required for HTTP MCP.");

const handle = createMcpHttpHandler({
  token,
  createServer: createMcpServer,
  allowedOrigins,
});
const http = createServer((request, response) => {
  void handle(request, response);
});

http.listen(port, "127.0.0.1", () => {
  console.log(JSON.stringify({ service: "akp-mcp-http", status: "UP", port }));
});
