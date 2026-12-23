/** What a program says about its request; never a cookie of a browser. */
const PASSED = [
  "authorization",
  "content-type",
  "idempotency-key",
  "accept",
  "mcp-protocol-version",
];
const PASSED_BACK = ["content-type", "content-disposition", "retry-after"];

/** Sends a program's request on to another server of AKP, and its answer back. */
export async function passThrough(
  request: Request,
  target: string,
  unavailable: string,
): Promise<Response> {
  const headers = new Headers();
  for (const name of PASSED) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const from = request.headers.get("x-forwarded-for");
  if (from) headers.set("x-forwarded-for", from);
  let answer: Response;
  try {
    answer = await fetch(target, {
      method: request.method,
      headers,
      redirect: "manual",
      cache: "no-store",
      signal: request.signal,
      ...(["GET", "HEAD"].includes(request.method)
        ? {}
        : { body: request.body, duplex: "half" }),
    } as RequestInit);
  } catch {
    return Response.json({ code: unavailable }, { status: 502 });
  }
  const back = new Headers({ "cache-control": "no-store" });
  for (const name of PASSED_BACK) {
    const value = answer.headers.get(name);
    if (value) back.set(name, value);
  }
  return new Response(answer.body, { status: answer.status, headers: back });
}

/** The address people and programs reach this console at. */
export function consoleAddress(
  headers: Pick<Headers, "get">,
  fallback = "http://127.0.0.1:3000",
): string {
  const configured = process.env.AKP_CONSOLE_URL?.trim().replace(/\/+$/u, "");
  if (configured) return configured;
  const own = new URL(fallback);
  const first = (name: string) => headers.get(name)?.split(",")[0]?.trim();
  const protocol = first("x-forwarded-proto") ?? own.protocol.replace(":", "");
  const host = first("x-forwarded-host") ?? headers.get("host") ?? own.host;
  // Only an address, whatever the headers say: it goes into commands.
  return /^https?$/u.test(protocol) &&
    /^(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:]+\])(?::\d{1,5})?$/u.test(host)
    ? new URL(`${protocol}://${host}`).origin
    : own.origin;
}

export const publicAddress = (request: Request): string =>
  consoleAddress(request.headers, request.url);
