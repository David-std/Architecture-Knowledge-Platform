import { afterEach, describe, expect, it, vi } from "vitest";
import { GET as callback } from "./callback/route";
import { POST as start } from "./start/route";

const site = "http://127.0.0.1:3000";

describe("Web OIDC sign-in routes", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("starts at the provider and binds the flow to this browser with an HttpOnly cookie", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              authorizationUrl: "https://id.example.test/authorize?state=s",
              browserBinding: "binding-1",
              expiresInSeconds: 600,
            }),
            { status: 201 },
          ),
      ),
    );
    const response = await start(
      new Request(`${site}/api/auth/oidc/start`, {
        method: "POST",
        headers: { origin: site, host: "127.0.0.1:3000" },
      }),
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://id.example.test/authorize?state=s",
    );
    const cookie = response.headers.getSetCookie()[0]!;
    expect(cookie).toMatch(/^akp_oidc_binding=binding-1;/u);
    expect(cookie).toMatch(/HttpOnly/iu);
    expect(cookie).toMatch(/SameSite=lax/iu);
    expect(cookie).toMatch(/Path=\/api\/auth\/oidc/u);
  });

  it("refuses a cross-origin start", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await start(
      new Request(`${site}/api/auth/oidc/start`, {
        method: "POST",
        headers: { origin: "https://evil.example", host: "127.0.0.1:3000" },
      }),
    );
    expect(response.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("completes with code, state and the browser binding, then enters from a same-site page", async () => {
    const headers = new Headers();
    headers.append(
      "set-cookie",
      "akp_session=s; Path=/; SameSite=Strict; HttpOnly",
    );
    headers.append("set-cookie", "akp_csrf=c; Path=/; SameSite=Strict");
    const fetchMock = vi.fn(
      async () => new Response("{}", { status: 201, headers }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const response = await callback(
      new Request(`${site}/api/auth/oidc/callback?code=code-1&state=state-1`, {
        headers: {
          host: "127.0.0.1:3000",
          cookie: "akp_oidc_binding=binding-1",
        },
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('http-equiv="refresh"');
    const [, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(JSON.parse(String(init.body))).toEqual({
      code: "code-1",
      state: "state-1",
      browserBinding: "binding-1",
    });
    const cookies = response.headers.getSetCookie();
    expect(cookies.some((c) => c.startsWith("akp_session=s"))).toBe(true);
    expect(cookies.some((c) => c.startsWith("akp_oidc_binding=;"))).toBe(true);
  });

  it("fails without the browser binding, without contacting the API", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await callback(
      new Request(`${site}/api/auth/oidc/callback?code=c&state=s`, {
        headers: { host: "127.0.0.1:3000" },
      }),
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`${site}/login?error=oidc`);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
