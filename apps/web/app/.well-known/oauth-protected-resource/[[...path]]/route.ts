import { publicAddress } from "../../../../lib/pass-through";

/** RFC 9728: who gives credentials for the MCP server. */
export function GET(request: Request): Response {
  const address = publicAddress(request);
  return Response.json({
    resource: `${address}/mcp`,
    authorization_servers: [address],
    bearer_methods_supported: ["header"],
    resource_name: "Architecture Knowledge Platform",
  });
}
