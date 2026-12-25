import { withSpan } from "@akp/observability";
import { recoveryHint } from "./recovery-hints.js";

export interface AkpApi {
  json: (route: string, init?: RequestInit) => Promise<unknown>;
  write: (
    route: string,
    idempotencyKey: string,
    body: unknown,
  ) => Promise<unknown>;
  /** A successful answer as it comes, for files. */
  raw: (route: string, init?: RequestInit) => Promise<Response>;
}

export interface AkpApiOptions {
  base: string;
  /** Whose authority the calls have. */
  token: string;
  fetchImpl?: typeof fetch;
  /** Longest wait for an answer; a cited answer may take minutes. */
  timeoutMs?: number;
}

/**
 * Calls the AKP API with one credential. A failure always says what happened
 * in words an agent can act on, also when the answer is not of the API, such
 * as the error page of a proxy.
 */
export function createAkpApi(options: AkpApiOptions): AkpApi {
  const base = options.base.replace(/\/+$/u, "");
  const raw = async (route: string, init?: RequestInit): Promise<Response> => {
    const template =
      route.split("?")[0]?.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, ":id") ??
      "/";
    return withSpan("mcp.tool", { "akp.mcp.route": template }, async () => {
      let response: Response;
      try {
        response = await (options.fetchImpl ?? fetch)(`${base}${route}`, {
          ...init,
          signal: AbortSignal.timeout(options.timeoutMs ?? 300_000),
          headers: {
            "content-type": "application/json",
            ...(init?.headers as Record<string, string> | undefined),
            authorization: `Bearer ${options.token}`,
          },
        });
      } catch (error) {
        const late = error instanceof Error && error.name === "TimeoutError";
        throw new Error(
          late
            ? "AKP_API_TIMEOUT: AKP took too long to answer. A write may have been done: retry it with the same idempotencyKey."
            : "AKP_API_UNREACHABLE: AKP does not answer. Retry later; retry a write with the same idempotencyKey.",
          { cause: error },
        );
      }
      if (response.ok) return response;
      const text = await response.text();
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        body = { code: "NOT_AN_AKP_ANSWER" };
      }
      const hint = recoveryHint(body);
      throw new Error(
        `AKP API ${response.status}: ${JSON.stringify(body)}${hint ? ` Hint: ${hint}` : ""}`,
      );
    });
  };
  const json = async (route: string, init?: RequestInit) => {
    const response = await raw(route, init);
    try {
      return (await response.json()) as unknown;
    } catch {
      throw new Error(
        "AKP_API_ANSWER_INVALID: the answer was not JSON; check that AKP_API_URL is the address of AKP.",
      );
    }
  };
  return {
    raw,
    json,
    write: (route, idempotencyKey, body) =>
      json(route, {
        method: "POST",
        headers: { "idempotency-key": idempotencyKey },
        body: JSON.stringify(body),
      }),
  };
}
