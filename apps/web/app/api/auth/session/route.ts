import { NextResponse } from "next/server";
import {
  api,
  forwardedSignInHeaders,
  loginRedirect,
  sameOrigin,
  sessionCookies,
} from "../../../../lib/sign-in";

/**
 * Sign-in with a local account password, and sign-out. A Web session is
 * opened only by a person signing in; an API token is never accepted here.
 */
export async function POST(request: Request) {
  const site = sameOrigin(request);
  if (!site) return new Response(null, { status: 403 });

  const form = await request.formData();
  const action = String(form.get("action") ?? "").trim();

  if (action === "logout") {
    const cookieHeader = request.headers.get("cookie") ?? "";
    const csrf = cookieHeader
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith("akp_csrf="))
      ?.slice("akp_csrf=".length);
    if (cookieHeader.includes("akp_session=") && csrf) {
      let revoked: Response;
      try {
        revoked = await fetch(`${api}/v1/auth/session/revoke`, {
          method: "POST",
          cache: "no-store",
          headers: {
            cookie: cookieHeader,
            "x-csrf-token": decodeURIComponent(csrf),
          },
        });
      } catch {
        return new Response(null, { status: 503 });
      }
      if (!revoked.ok && revoked.status !== 401) {
        return new Response(null, { status: revoked.status });
      }
    }
    const response = loginRedirect(site);
    response.cookies.delete("akp_session");
    response.cookies.delete("akp_csrf");
    return response;
  }

  const email = String(form.get("email") ?? "").trim();
  const password = String(form.get("password") ?? "");
  if (!email || !password || email.length > 320 || password.length > 1024)
    return loginRedirect(site, "invalid");

  let upstream: Response;
  try {
    upstream = await fetch(`${api}/v1/auth/sign-in/password`, {
      method: "POST",
      cache: "no-store",
      headers: forwardedSignInHeaders(request),
      body: JSON.stringify({ email, password }),
    });
  } catch {
    return loginRedirect(site, "unavailable");
  }

  if (upstream.status === 429) return loginRedirect(site, "throttled");
  if (upstream.status === 401 || upstream.status === 400)
    return loginRedirect(site, "invalid");
  if (!upstream.ok) return loginRedirect(site, "unavailable");
  const cookies = sessionCookies(upstream, site);
  if (
    !cookies.some((value) => value.startsWith("akp_session=")) ||
    !cookies.some((value) => value.startsWith("akp_csrf="))
  ) {
    return loginRedirect(site, "unavailable");
  }

  const response = NextResponse.redirect(new URL("/", site), 303);
  for (const cookie of cookies) response.headers.append("set-cookie", cookie);
  return response;
}
