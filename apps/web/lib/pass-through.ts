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
export function publicAddress(request: Request): string {
  const configured = process.env.AKP_CONSOLE_URL?.trim().replace(/\/+$/u, "");
  if (configured) return configured;
  const { protocol, host } = new URL(request.url);
  const first = (name: string) =>
    request.headers.get(name)?.split(",")[0]?.trim();
  return `${first("x-forwarded-proto") ?? protocol.replace(":", "")}://${first("x-forwarded-host") ?? request.headers.get("host") ?? host}`;
}
