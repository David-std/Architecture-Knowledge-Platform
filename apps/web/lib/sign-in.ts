import { NextResponse } from "next/server";

export const api = process.env.AKP_API_URL ?? "http://127.0.0.1:8080";

export type LoginError =
  "invalid" | "throttled" | "unavailable" | "oidc" | "expired";

export function loginRedirect(site: string, error?: LoginError) {
  const target = error ? `/login?error=${error}` : "/login";
  return NextResponse.redirect(new URL(target, site), 303);
}

/**
 * The browser origin of a state-changing request, or null when it is missing
 * or not this host (cross-site form posts and login CSRF are refused).
 */
export function sameOrigin(request: Request): string | null {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  try {
    const browserOrigin = new URL(origin ?? "");
    if (!host || browserOrigin.host !== host) return null;
    return browserOrigin.origin;
  } catch {
    return null;
  }
}

/**
 * Headers that tell the API who is signing in from where: the client address
 * (for sign-in throttling; the API trusts it only from a configured proxy),
 * the user agent and the session the browser holds (revoked on sign-in).
 */
export function forwardedSignInHeaders(
  request: Request,
): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  const forwardedFor = request.headers
    .get("x-forwarded-for")
    ?.split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .at(-1);
  if (forwardedFor) headers["x-forwarded-for"] = forwardedFor;
  const userAgent = request.headers.get("user-agent");
  if (userAgent) headers["user-agent"] = userAgent;
  const session = (request.headers.get("cookie") ?? "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith("akp_session="));
  if (session) headers.cookie = session;
  return headers;
}

/** Session cookies from the API, with Secure added when the site is HTTPS. */
export function sessionCookies(upstream: Response, site: string): string[] {
  const secure = new URL(site).protocol === "https:";
  return upstream.headers
    .getSetCookie()
    .filter(
      (value) =>
        value.startsWith("akp_session=") || value.startsWith("akp_csrf="),
    )
    .map((value) =>
      secure && !/;\s*Secure/iu.test(value) ? `${value}; Secure` : value,
    );
}

interface SignInMethods {
  oidc: { enabled: boolean; displayName?: string };
  /** Whether anyone may make an account on their own. */
  signUp: { enabled: boolean };
}

/** The ways in that the API offers; the password one is always there. */
export async function signInMethods(): Promise<SignInMethods> {
  const none = { oidc: { enabled: false }, signUp: { enabled: false } };
  try {
    const response = await fetch(`${api}/v1/auth/methods`, {
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    if (response.ok)
      return { ...none, ...((await response.json()) as SignInMethods) };
  } catch {
    // The password form still renders; the API reports unavailability.
  }
  return none;
}
