import { askApi } from "../../../lib/oauth";
import { publicAddress } from "../../../lib/pass-through";

/**
 * An application sends its person here. The request becomes one more to
 * approve, on the page where every connection is approved. When the
 * application or its address is not known nobody is sent anywhere else.
 */
export async function GET(request: Request): Promise<Response> {
  const asked = new URL(request.url).searchParams;
  const page = (query: string) =>
    Response.redirect(`${publicAddress(request)}/conectar?${query}`, 303);
  if (
    asked.get("response_type") !== "code" ||
    asked.get("code_challenge_method") !== "S256"
  )
    return page("resultado=error");
  const state = asked.get("state");
  try {
    const { status, body } = await askApi(
      request,
      "/v1/connections/oauth/authorizations",
      {
        clientId: asked.get("client_id"),
        redirectUri: asked.get("redirect_uri"),
        codeChallenge: asked.get("code_challenge"),
        ...(state === null ? {} : { state }),
      },
    );
    return page(
      status === 201 ? `codigo=${String(body.userCode)}` : "resultado=error",
    );
  } catch {
    return page("resultado=error");
  }
}
