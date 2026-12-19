import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

const browserOrigin = "http://127.0.0.1:3000";

function loginRequest(
  origin = browserOrigin,
  fields: Record<string, string> = {
    email: "ana@example.test",
    password: "una frase de paso larga",
  },
  headers: Record<string, string> = {},
) {
  return new Request("http://localhost:3000/api/auth/session", {
    method: "POST",
    headers: {
      origin,
      host: "127.0.0.1:3000",
      "content-type": "application/x-www-form-urlencoded",
      ...headers,
    },
    body: new URLSearchParams(fields),
  });
}

function upstreamCookies(status = 201) {
  const headers = new Headers();
  headers.append(
    "set-cookie",
    "akp_session=session; Path=/; Max-Age=28800; SameSite=Strict; HttpOnly",
  );
  headers.append(
    "set-cookie",
    "akp_csrf=csrf; Path=/; Max-Age=28800; SameSite=Strict",
  );
  return new Response("{}", { status, headers });
}

describe("Web sign-in form", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("signs in with e-mail and password and passes both session cookies through", async () => {
    const fetchMock = vi.fn(async () => upstreamCookies());
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(
      loginRequest(browserOrigin, undefined, {
        "x-forwarded-for": "203.0.113.5",
        cookie: "akp_session=previous; other=1",
      }),
    );

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`${browserOrigin}/`);
    expect(response.headers.getSetCookie()).toHaveLength(2);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toMatch(/\/v1\/auth\/sign-in\/password$/u);
    expect(JSON.parse(String(init.body))).toEqual({
      email: "ana@example.test",
      password: "una frase de paso larga",
    });
    const sent = init.headers as Record<string, string>;
    // No API token is ever sent; the presented session is forwarded so the
    // API can rotate it.
    expect(sent.authorization).toBeUndefined();
    expect(sent.cookie).toBe("akp_session=previous");
    expect(sent["x-forwarded-for"]).toBe("203.0.113.5");
  });

  it("marks the cookies Secure when the console is served over HTTPS", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => upstreamCookies()),
    );
    const response = await POST(
      new Request("https://akp.example.test/api/auth/session", {
        method: "POST",
        headers: {
          origin: "https://akp.example.test",
          host: "akp.example.test",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          email: "ana@example.test",
          password: "una frase de paso larga",
        }),
      }),
    );
    for (const cookie of response.headers.getSetCookie())
      expect(cookie).toMatch(/; Secure$/u);
  });

  it("rejects a cross-origin form before contacting the API", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(loginRequest("https://other.example"));

    expect(response.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps credentials out of the redirect URL on failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 401 })),
    );
    const response = await POST(loginRequest());
    expect(response.headers.get("location")).toBe(
      `${browserOrigin}/login?error=invalid`,
    );
  });

  it("tells the person to wait when sign-in is throttled", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 429 })),
    );
    const response = await POST(loginRequest());
    expect(response.headers.get("location")).toBe(
      `${browserOrigin}/login?error=throttled`,
    );
  });

  it("no longer accepts an API token in place of a password", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await POST(
      loginRequest(browserOrigin, { token: "a-person-api-token" }),
    );
    expect(response.headers.get("location")).toBe(
      `${browserOrigin}/login?error=invalid`,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("handles logout by clearing session cookies and redirecting to login", async () => {
    const fetchMock = vi.fn(
      async () => new Response('{"status":"REVOKED"}', { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const logoutReq = new Request("http://localhost:3000/api/auth/session", {
      method: "POST",
      headers: {
        origin: browserOrigin,
        host: "127.0.0.1:3000",
        "content-type": "application/x-www-form-urlencoded",
        cookie: "akp_session=session; akp_csrf=csrf",
      },
      body: new URLSearchParams({ action: "logout" }),
    });

    const response = await POST(logoutReq);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/v1\/auth\/session\/revoke$/),
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          cookie: "akp_session=session; akp_csrf=csrf",
          "x-csrf-token": "csrf",
        }),
      }),
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`${browserOrigin}/login`);
    const setCookies = response.headers.getSetCookie();
    expect(setCookies.some((c) => c.includes("akp_session=;"))).toBe(true);
    expect(setCookies.some((c) => c.includes("akp_csrf=;"))).toBe(true);
  });
});
