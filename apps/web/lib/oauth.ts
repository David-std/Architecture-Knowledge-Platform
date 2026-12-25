import { api } from "./sign-in";

/** An answer in the words of RFC 6749, which applications understand. */
export const oauthError = (error: string, status = 400) =>
  Response.json(
    { error },
    { status, headers: { "cache-control": "no-store" } },
  );

export async function askApi(
  request: Request,
  route: string,
  body: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const from = request.headers.get("x-forwarded-for");
  const answer = await fetch(`${api}${route}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(from ? { "x-forwarded-for": from } : {}),
    },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  return {
    status: answer.status,
    body: (await answer.json().catch(() => ({}))) as Record<string, unknown>,
  };
}
