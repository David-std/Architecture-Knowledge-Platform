import { askApi, oauthError } from "../../../lib/oauth";

/** RFC 7591: an application says what it is called and where it listens. */
export async function POST(request: Request): Promise<Response> {
  const asked = (await request.json().catch(() => null)) as {
    client_name?: unknown;
    redirect_uris?: unknown;
  } | null;
  if (!asked) return oauthError("invalid_client_metadata");
  const name =
    typeof asked.client_name === "string" && asked.client_name.trim()
      ? asked.client_name.trim().slice(0, 120)
      : "MCP";
  const { status, body } = await askApi(
    request,
    "/v1/connections/oauth/clients",
    { clientName: name, redirectUris: asked.redirect_uris },
  );
  if (status !== 201)
    return oauthError(
      status === 400 ? "invalid_redirect_uri" : "temporarily_unavailable",
      status === 400 ? 400 : 503,
    );
  return Response.json(
    {
      client_id: body.clientId,
      client_name: name,
      redirect_uris: asked.redirect_uris,
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    { status: 201, headers: { "cache-control": "no-store" } },
  );
}
