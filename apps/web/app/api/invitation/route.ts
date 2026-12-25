import { NextResponse } from "next/server";
import {
  api,
  forwardedSignInHeaders,
  sameOrigin,
  sessionCookies,
} from "../../../lib/sign-in";

const ROUTES: Readonly<Record<string, string>> = {
  preview: "/v1/invitations/preview",
  accept: "/v1/invitations/accept",
};

/**
 * An invitation as the browser that holds its link sees it. Accepting with a
 * new account signs the person in with the password they have just chosen;
 * accepting with an existing one uses the session they are signed in with.
 */
export async function POST(request: Request) {
  const site = sameOrigin(request);
  if (!site) return new Response(null, { status: 403 });
  const { step, ...body } = (await request.json()) as {
    step?: string;
    token?: string;
    displayName?: string;
    password?: string;
  };
  if (step === "signed-in") {
    const cookie = request.headers.get("cookie") ?? "";
    const csrf = /(?:^|;\s*)akp_csrf=([^;]+)/u.exec(cookie)?.[1];
    if (!cookie.includes("akp_session=") || !csrf)
      return NextResponse.json({ code: "SIGN_IN_FIRST" }, { status: 401 });
    const response = await fetch(`${api}/v1/invitations/accept-signed-in`, {
      method: "POST",
      cache: "no-store",
      headers: {
        "content-type": "application/json",
        cookie,
        "x-csrf-token": decodeURIComponent(csrf),
      },
      body: JSON.stringify({ token: body.token }),
    });
    return NextResponse.json(await response.json(), {
      status: response.status,
    });
  }
  const route = Object.hasOwn(ROUTES, step ?? "") ? ROUTES[step!]! : null;
  if (!route) return new Response(null, { status: 400 });
  const post = (url: string, payload: object) =>
    fetch(`${api}${url}`, {
      method: "POST",
      cache: "no-store",
      headers: forwardedSignInHeaders(request),
      body: JSON.stringify(payload),
    });
  const answer = await post(route, body);
  const result = (await answer.json()) as Record<string, unknown>;
  const response = NextResponse.json(result, {
    status: answer.status,
    headers: { "cache-control": "no-store" },
  });
  if (step === "accept" && answer.ok) {
    const session = await post("/v1/auth/sign-in/password", {
      email: result.email,
      password: body.password,
    });
    for (const cookie of session.ok ? sessionCookies(session, site) : [])
      response.headers.append("set-cookie", cookie);
  }
  return response;
}
