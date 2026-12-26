import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const redirect = vi.fn((destination: string): never => {
  throw new Error(`NEXT_REDIRECT:${destination}`);
});

const cookieValues = new Map<string, string>();
const arrived = new Headers();

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    get: vi.fn((name: string) =>
      cookieValues.has(name) ? { value: cookieValues.get(name) } : undefined,
    ),
  })),
  headers: vi.fn(async () => arrived),
}));

vi.mock("next/navigation", () => ({ redirect }));

describe("AKP web authentication boundary", () => {
  beforeEach(() => {
    vi.resetModules();
    redirect.mockClear();
    vi.unstubAllGlobals();
    cookieValues.clear();
  });

  afterEach(() => {
    delete process.env.AKP_API_TOKEN;
  });

  it("redirects an unauthenticated server render to login", async () => {
    const { akp } = await import("./api.js");

    await expect(akp("/v1/status")).rejects.toThrow("NEXT_REDIRECT:/login");
    expect(redirect).toHaveBeenCalledWith("/login");
  });

  it("never falls back to an API token configured for the server", async () => {
    process.env.AKP_API_TOKEN = "configured-service-token";
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { akp } = await import("./api.js");

    await expect(akp("/v1/status")).rejects.toThrow("NEXT_REDIRECT:/login");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("redirects an expired session instead of rendering 500", async () => {
    cookieValues.set("akp_session", "expired-session");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ code: "INVALID_TOKEN" }), {
            status: 401,
            headers: { "content-type": "application/json" },
          }),
      ),
    );
    const { akp } = await import("./api.js");

    await expect(akp("/v1/status")).rejects.toThrow("NEXT_REDIRECT:/login");
    expect(redirect).toHaveBeenCalledWith("/login");
  });

  it("sends the session cookie, CSRF on writes, and JSON only with a body", async () => {
    cookieValues.set("akp_session", "session-value");
    cookieValues.set("akp_csrf", "csrf-value");
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { akp } = await import("./api.js");

    await akp("/v1/resource");
    await akp("/v1/resource", { method: "DELETE" });
    await akp("/v1/resource", { method: "PUT", body: "{}" });
    const headers = fetchMock.mock.calls.map(
      (call) =>
        (call as unknown as [string, RequestInit])[1].headers as Record<
          string,
          string
        >,
    );
    expect(headers[0]).toMatchObject({ cookie: "akp_session=session-value" });
    expect(headers[0]?.["x-csrf-token"]).toBeUndefined();
    expect(headers[0]?.authorization).toBeUndefined();
    expect(headers[1]?.["content-type"]).toBeUndefined();
    expect(headers[1]?.["x-csrf-token"]).toBe("csrf-value");
    expect(headers[2]?.["content-type"]).toBe("application/json");
  });

  it("says whose address the request came from", async () => {
    cookieValues.set("akp_session", "session-value");
    arrived.set("x-forwarded-for", "203.0.113.7");
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { akp } = await import("./api.js");
    await akp("/v1/resource");
    arrived.delete("x-forwarded-for");
    await akp("/v1/resource");
    const sent = fetchMock.mock.calls.map(
      (call) =>
        (call as unknown as [string, RequestInit])[1].headers as Record<
          string,
          string
        >,
    );
    expect(sent[0]?.["x-forwarded-for"]).toBe("203.0.113.7");
    expect(sent[1]).not.toHaveProperty("x-forwarded-for");
  });
});
