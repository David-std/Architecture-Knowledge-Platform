import { NextResponse } from "next/server";
import {
  api,
  forwardedSignInHeaders,
  loginRedirect,
  sameOrigin,
} from "../../../../../lib/sign-in";

const OIDC_BINDING_COOKIE = "akp_oidc_binding";

/**
 * Starts an OIDC sign-in: the API records a single-use state, nonce and PKCE
 * verifier, and this browser receives an HttpOnly binding cookie so only the
 * browser that started the sign-in can complete it.
 */
export async function POST(request: Request) {
  const site = sameOrigin(request);
  if (!site) return new Response(null, { status: 403 });
  let upstream: Response;
  try {
    upstream = await fetch(`${api}/v1/auth/oidc/start`, {
      method: "POST",
      cache: "no-store",
      headers: forwardedSignInHeaders(request),
      body: "{}",
    });
  } catch {
    return loginRedirect(site, "unavailable");
  }
  if (!upstream.ok) return loginRedirect(site, "oidc");
  const body = (await upstream.json()) as {
    authorizationUrl?: string;
    browserBinding?: string;
    expiresInSeconds?: number;
  };
  if (!body.authorizationUrl || !body.browserBinding)
    return loginRedirect(site, "oidc");
  const response = NextResponse.redirect(body.authorizationUrl, 303);
  response.cookies.set(OIDC_BINDING_COOKIE, body.browserBinding, {
    httpOnly: true,
    // Lax, not Strict: the provider sends the browser back with a top-level
    // cross-site navigation, which must carry this cookie.
    sameSite: "lax",
    secure: new URL(site).protocol === "https:",
    path: "/api/auth/oidc",
    maxAge: body.expiresInSeconds ?? 600,
  });
  return response;
}
