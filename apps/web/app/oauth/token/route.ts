import { askApi, oauthError } from "../../../lib/oauth";

/** The code of an approval, once, for the token of the connection. */
export async function POST(request: Request): Promise<Response> {
  const form = new URLSearchParams(await request.text());
  if (form.get("grant_type") !== "authorization_code")
    return oauthError("unsupported_grant_type");
  try {
    const { status, body } = await askApi(
      request,
      "/v1/connections/oauth/token",
      {
        clientId: form.get("client_id"),
        redirectUri: form.get("redirect_uri"),
        code: form.get("code"),
        codeVerifier: form.get("code_verifier"),
      },
    );
    if (status !== 201)
      return oauthError(status >= 500 ? "server_error" : "invalid_grant");
    const { expiresAt } = body.connection as { expiresAt: string };
    return Response.json(
      {
        access_token: body.token,
        token_type: "Bearer",
        expires_in: Math.max(
          0,
          Math.floor((Date.parse(expiresAt) - Date.now()) / 1000),
        ),
      },
      { headers: { "cache-control": "no-store", pragma: "no-cache" } },
    );
  } catch {
    return oauthError("server_error", 503);
  }
}
