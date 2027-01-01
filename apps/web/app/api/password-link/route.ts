import { NextResponse } from "next/server";
import {
  api,
  forwardedSignInHeaders,
  sameOrigin,
  sessionCookies,
} from "../../../lib/sign-in";

/** Whoever holds the link chooses another password and comes in with it. */
export async function POST(request: Request) {
  const site = sameOrigin(request);
  if (!site) return new Response(null, { status: 403 });
  const { token, password } = (await request.json()) as {
    token?: string;
    password?: string;
  };
  const post = (url: string, payload: object) =>
    fetch(`${api}${url}`, {
      method: "POST",
      cache: "no-store",
      headers: forwardedSignInHeaders(request),
      body: JSON.stringify(payload),
    });
  const answer = await post(
    password === undefined
      ? "/v1/auth/password-link/preview"
      : "/v1/auth/password-link",
    { token, ...(password === undefined ? {} : { password }) },
  );
  const result = (await answer.json()) as Record<string, unknown>;
  const response = NextResponse.json(result, {
    status: answer.status,
    headers: { "cache-control": "no-store" },
  });
  if (password !== undefined && answer.ok) {
    const session = await post("/v1/auth/sign-in/password", {
      email: result.email,
      password,
    });
    for (const cookie of session.ok ? sessionCookies(session, site) : [])
      response.headers.append("set-cookie", cookie);
  }
  return response;
}
