import { passThrough } from "../../../lib/pass-through";
import { api } from "../../../lib/sign-in";

/** Signing in a program is the only thing done before having a token. */
const WITHOUT_TOKEN = new Set([
  "/v1/connections/device",
  "/v1/connections/device/token",
]);

/**
 * The API at the address of the console, so that a team needs only one: the
 * command line and connected applications call it with their own token. A
 * browser session is never used here: cookies are not passed on.
 */
function pass(request: Request): Promise<Response> | Response {
  const { pathname, search } = new URL(request.url);
  if (!request.headers.get("authorization") && !WITHOUT_TOKEN.has(pathname))
    return Response.json({ code: "AUTHENTICATION_REQUIRED" }, { status: 401 });
  return passThrough(request, `${api}${pathname}${search}`, "API_UNAVAILABLE");
}

export {
  pass as DELETE,
  pass as GET,
  pass as PATCH,
  pass as POST,
  pass as PUT,
};
