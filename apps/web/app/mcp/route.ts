import { passThrough, publicAddress } from "../../lib/pass-through";

const server = (process.env.AKP_MCP_URL ?? "http://127.0.0.1:8081").replace(
  /\/+$/u,
  "",
);

/**
 * MCP at the address of the console. Without a valid credential the answer
 * says where to sign in, and the application takes its person there.
 */
export async function POST(request: Request): Promise<Response> {
  const signIn = () =>
    Response.json(
      { code: "AUTHENTICATION_REQUIRED" },
      {
        status: 401,
        headers: {
          "www-authenticate": `Bearer resource_metadata="${publicAddress(request)}/.well-known/oauth-protected-resource/mcp"`,
        },
      },
    );
  if (!request.headers.get("authorization")) return signIn();
  const answer = await passThrough(request, `${server}/mcp`, "MCP_UNAVAILABLE");
  return answer.status === 401 ? signIn() : answer;
}
