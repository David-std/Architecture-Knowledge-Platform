import { createServer } from "node:http";
import { createAkpApi } from "./api.js";
import { createMcpHttpHandler } from "./http-handler.js";
import { serverForPeople } from "./people.js";
import { loadMcpRuntimeConfig } from "./runtime-config.js";
import { createMcpServer } from "./server.js";

const { port, host, allowedOrigins } = loadMcpRuntimeConfig();
const base = process.env.AKP_API_URL ?? "http://127.0.0.1:8080";
const token = process.env.AKP_API_TOKEN;

const handle = createMcpHttpHandler({
  serverFor: serverForPeople({
    base,
    shared: token
      ? {
          token,
          server: () => createMcpServer({ api: createAkpApi({ base, token }) }),
        }
      : undefined,
  }),
  allowedOrigins,
});
const http = createServer((request, response) => {
  void handle(request, response);
});

http.listen(port, host, () => {
  console.log(JSON.stringify({ service: "akp-mcp-http", status: "UP", port }));
});
