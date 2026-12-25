import { t } from "../../../../../lib/i18n";
import {
  api,
  forwardedSignInHeaders,
  loginRedirect,
  sessionCookies,
} from "../../../../../lib/sign-in";

const BINDING_COOKIE = "akp_oidc_binding";

function bindingOf(request: Request): string {
  const part = (request.headers.get("cookie") ?? "")
    .split(";")
    .map((value) => value.trim())
    .find((value) => value.startsWith(`${BINDING_COOKIE}=`));
  if (!part) return "";
  try {
    return decodeURIComponent(part.slice(BINDING_COOKIE.length + 1));
  } catch {
    return "";
  }
}

function clearBinding(secure: boolean): string {
  return `${BINDING_COOKIE}=; Path=/api/auth/oidc; Max-Age=0; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}

/**
 * The identity provider returns the browser here. The API checks the state
 * (single use), this browser's binding, the PKCE verifier and the ID token's
 * nonce before it opens a Web session for an existing, mapped user.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const host = request.headers.get("host") ?? url.host;
  const protocol =
    request.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "");
  const site = `${protocol}://${host}`;
  const secure = protocol === "https";
  const code = url.searchParams.get("code") ?? "";
  const state = url.searchParams.get("state") ?? "";
  const browserBinding = bindingOf(request);
  const fail = () => {
    const response = loginRedirect(site, "oidc");
    response.headers.append("set-cookie", clearBinding(secure));
    return response;
  };
  if (!code || !state || !browserBinding || url.searchParams.has("error"))
    return fail();
  let upstream: Response;
  try {
    upstream = await fetch(`${api}/v1/auth/oidc/callback`, {
      method: "POST",
      cache: "no-store",
      headers: forwardedSignInHeaders(request),
      body: JSON.stringify({ code, state, browserBinding }),
    });
  } catch {
    return fail();
  }
  if (!upstream.ok) return fail();
  const cookies = sessionCookies(upstream, site);
  if (!cookies.some((value) => value.startsWith("akp_session="))) return fail();
  // The session cookies are SameSite=Strict and this response ends a
  // cross-site navigation, so the console is entered from a same-site
  // document instead of a redirect.
  const headers = new Headers({
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
  });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  headers.append("set-cookie", clearBinding(secure));
  return new Response(
    t(
      '<!doctype html><html lang="es"><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/"><title>Entrando…</title></head><body><p>Entrando a la consola… <a href="/">Continuar</a></p></body></html>',
    ),
    { status: 200, headers },
  );
}
