import { api } from "../../../lib/sign-in";

/**
 * The API at the address of the console, so that a team needs only one: the
 * command line and connected applications call it with their own token. A
 * browser session is never used here: cookies are not passed on.
 */
const PASSED = ["authorization", "content-type", "idempotency-key", "accept"];
/** Signing in a program is the only thing done before having a token. */
const WITHOUT_TOKEN = new Set([
  "/v1/connections/device",
  "/v1/connections/device/token",
]);

async function pass(request: Request): Promise<Response> {
  const { pathname, search } = new URL(request.url);
  if (!request.headers.get("authorization") && !WITHOUT_TOKEN.has(pathname))
    return Response.json({ code: "AUTHENTICATION_REQUIRED" }, { status: 401 });
  const headers = new Headers();
  for (const name of PASSED) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const from = request.headers.get("x-forwarded-for");
  if (from) headers.set("x-forwarded-for", from);
  let answer: Response;
  try {
    answer = await fetch(`${api}${pathname}${search}`, {
      method: request.method,
      headers,
      redirect: "manual",
      cache: "no-store",
      ...(["GET", "HEAD"].includes(request.method)
        ? {}
        : { body: request.body, duplex: "half" }),
    } as RequestInit);
  } catch {
    return Response.json({ code: "API_UNAVAILABLE" }, { status: 502 });
  }
  const passedBack = new Headers({ "cache-control": "no-store" });
  for (const name of ["content-type", "content-disposition", "retry-after"]) {
    const value = answer.headers.get(name);
    if (value) passedBack.set(name, value);
  }
  return new Response(answer.body, {
    status: answer.status,
    headers: passedBack,
  });
}

export {
  pass as DELETE,
  pass as GET,
  pass as PATCH,
  pass as POST,
  pass as PUT,
};
