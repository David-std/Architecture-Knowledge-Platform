import { NextResponse } from "next/server";
import {
  api,
  forwardedSignInHeaders,
  sameOrigin,
  sessionCookies,
} from "../../../lib/sign-in";

/** Makes an account for whoever comes on their own, and signs them in. */
export async function POST(request: Request) {
  const site = sameOrigin(request);
  if (!site) return new Response(null, { status: 403 });
  const { email, displayName, password, team } =
    (await request.json()) as Record<string, unknown>;
  const post = (url: string, payload: object) =>
    fetch(`${api}${url}`, {
      method: "POST",
      cache: "no-store",
      headers: forwardedSignInHeaders(request),
      body: JSON.stringify(payload),
    });
  const made = await post("/v1/auth/sign-up", {
    email,
    displayName,
    password,
    team,
  });
  const response = NextResponse.json(await made.json(), {
    status: made.status,
    headers: { "cache-control": "no-store" },
  });
  if (made.ok) {
    const session = await post("/v1/auth/sign-in/password", {
      email,
      password,
    });
    for (const cookie of session.ok ? sessionCookies(session, site) : [])
      response.headers.append("set-cookie", cookie);
  }
  return response;
}
