import { publicAddress } from "../../../../lib/pass-through";

/** RFC 8414: how an application signs its person in. */
export function GET(request: Request): Response {
  const address = publicAddress(request);
  return Response.json({
    issuer: address,
    authorization_endpoint: `${address}/oauth/authorize`,
    token_endpoint: `${address}/oauth/token`,
    registration_endpoint: `${address}/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
  });
}
