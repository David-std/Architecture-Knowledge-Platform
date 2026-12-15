import { describe, expect, it } from "vitest";
import { SignJWT, exportJWK, generateKeyPair, type JWK } from "jose";
import { isPublicSignInRoute } from "../src/auth.js";
import {
  OidcClient,
  OidcSignInError,
  emailDomainAllowed,
  pkceChallenge,
} from "../src/oidc.js";
import { sessionCookie } from "../src/routes/web-auth.js";
import { trustedProxySetting } from "../src/trusted-proxy.js";
import {
  WebSignInConfigError,
  oidcConfigFromEnv,
  webSignInConfigFromEnv,
  type OidcConfig,
} from "../src/web-sign-in-config.js";

describe("session cookies", () => {
  it("makes the session cookie HttpOnly and both cookies SameSite=Strict", () => {
    const session = sessionCookie("akp_session", "s", 600, false);
    const csrf = sessionCookie("akp_csrf", "c", 600, false);
    expect(session).toBe(
      "akp_session=s; Path=/; Max-Age=600; SameSite=Strict; HttpOnly",
    );
    expect(csrf).toBe("akp_csrf=c; Path=/; Max-Age=600; SameSite=Strict");
  });

  it("adds Secure when the request is HTTPS or Secure is forced", () => {
    expect(sessionCookie("akp_session", "s", 600, true)).toMatch(/; Secure$/u);
    expect(sessionCookie("akp_csrf", "c", 600, true)).toMatch(/; Secure$/u);
  });
});

describe("Web session timeouts", () => {
  it("defaults to an 8-hour absolute and a 30-minute idle timeout", () => {
    expect(webSignInConfigFromEnv({}).timeouts).toEqual({
      absoluteMinutes: 480,
      idleMinutes: 30,
    });
  });

  it("accepts bounded settings and refuses out-of-range ones", () => {
    expect(
      webSignInConfigFromEnv({
        AKP_WEB_SESSION_ABSOLUTE_MINUTES: "60",
        AKP_WEB_SESSION_IDLE_MINUTES: "15",
      }).timeouts,
    ).toEqual({ absoluteMinutes: 60, idleMinutes: 15 });
    expect(() =>
      webSignInConfigFromEnv({ AKP_WEB_SESSION_ABSOLUTE_MINUTES: "721" }),
    ).toThrow(WebSignInConfigError);
    expect(() =>
      webSignInConfigFromEnv({
        AKP_WEB_SESSION_ABSOLUTE_MINUTES: "60",
        AKP_WEB_SESSION_IDLE_MINUTES: "90",
      }),
    ).toThrow(WebSignInConfigError);
    expect(() =>
      webSignInConfigFromEnv({ AKP_WEB_SESSION_IDLE_MINUTES: "1" }),
    ).toThrow(WebSignInConfigError);
  });

  it("forces Secure cookies in production or when configured", () => {
    expect(webSignInConfigFromEnv({}).forceSecureCookies).toBe(false);
    expect(
      webSignInConfigFromEnv({ AKP_COOKIE_SECURE: "true" }).forceSecureCookies,
    ).toBe(true);
    expect(
      webSignInConfigFromEnv({ NODE_ENV: "production" }).forceSecureCookies,
    ).toBe(true);
  });
});

describe("public sign-in routes", () => {
  it("are exactly the sign-in routes and the refused token exchange", () => {
    expect(isPublicSignInRoute("POST", "/v1/auth/sign-in/password")).toBe(true);
    expect(isPublicSignInRoute("GET", "/v1/auth/methods")).toBe(true);
    expect(isPublicSignInRoute("POST", "/v1/auth/oidc/start")).toBe(true);
    expect(isPublicSignInRoute("POST", "/v1/auth/oidc/callback")).toBe(true);
    expect(isPublicSignInRoute("POST", "/v1/auth/session")).toBe(true);
    expect(isPublicSignInRoute("GET", "/v1/auth/session")).toBe(false);
    expect(isPublicSignInRoute("POST", "/v1/auth/session/revoke")).toBe(false);
    expect(isPublicSignInRoute("GET", "/v1/auth/sign-in/password")).toBe(false);
  });
});

describe("trusted proxies", () => {
  it("trusts loopback by default and never every peer", () => {
    expect(trustedProxySetting(undefined)).toEqual(["loopback"]);
    expect(trustedProxySetting("none")).toBe(false);
    expect(trustedProxySetting("10.0.0.0/8, loopback")).toEqual([
      "10.0.0.0/8",
      "loopback",
    ]);
    expect(() => trustedProxySetting("true")).toThrow();
    expect(() => trustedProxySetting("*")).toThrow();
  });
});

describe("OIDC configuration", () => {
  const base = {
    AKP_OIDC_ISSUER: "https://id.example.test",
    AKP_OIDC_CLIENT_ID: "akp-console",
    AKP_OIDC_REDIRECT_URI: "https://akp.example.test/api/auth/oidc/callback",
  };

  it("is off unless an issuer is configured", () => {
    expect(oidcConfigFromEnv({})).toBeNull();
  });

  it("reads the client secret from the variable it names", () => {
    const config = oidcConfigFromEnv({
      ...base,
      AKP_OIDC_CLIENT_SECRET_ENV: "TEAM_IDP_SECRET",
      TEAM_IDP_SECRET: "s3cr3t-value",
      AKP_OIDC_ALLOWED_EMAIL_DOMAINS: "Example.test, other.test",
    });
    expect(config).toMatchObject({
      clientSecret: "s3cr3t-value",
      scopes: "openid email profile",
      allowedEmailDomains: ["example.test", "other.test"],
    });
    expect(() =>
      oidcConfigFromEnv({ ...base, AKP_OIDC_CLIENT_SECRET_ENV: "MISSING_VAR" }),
    ).toThrow(WebSignInConfigError);
  });

  it("refuses a partial or insecure configuration", () => {
    expect(() =>
      oidcConfigFromEnv({ AKP_OIDC_ISSUER: base.AKP_OIDC_ISSUER }),
    ).toThrow(/AKP_OIDC_CLIENT_ID/u);
    expect(() =>
      oidcConfigFromEnv({ ...base, AKP_OIDC_ISSUER: "http://id.example.test" }),
    ).toThrow(/https/u);
    expect(() =>
      oidcConfigFromEnv({ ...base, AKP_OIDC_SCOPES: "email profile" }),
    ).toThrow(/openid/u);
    expect(
      oidcConfigFromEnv({ ...base, AKP_OIDC_ISSUER: "http://127.0.0.1:9999" }),
    ).not.toBeNull();
  });

  it("matches e-mail domains exactly", () => {
    expect(emailDomainAllowed("ana@example.test", ["example.test"])).toBe(true);
    expect(emailDomainAllowed("ana@evil-example.test", ["example.test"])).toBe(
      false,
    );
    expect(emailDomainAllowed("ana@sub.example.test", ["example.test"])).toBe(
      false,
    );
  });
});

/** A mocked identity provider: discovery, JWKS and token endpoints in memory. */
async function mockedIssuer(options: { issuerInDiscovery?: string } = {}) {
  const issuer = "https://id.example.test";
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" };
  const config: OidcConfig = {
    issuer,
    clientId: "akp-console",
    clientSecret: "client-secret",
    redirectUri: "https://akp.example.test/api/auth/oidc/callback",
    scopes: "openid email profile",
    allowedEmailDomains: ["example.test"],
    displayName: "Test IdP",
  };
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  let idToken = "";
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const href = String(url);
    requests.push({ url: href, ...(init ? { init } : {}) });
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    if (href === `${issuer}/.well-known/openid-configuration`)
      return json({
        issuer: options.issuerInDiscovery ?? issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        code_challenge_methods_supported: ["S256"],
      });
    if (href === `${issuer}/jwks`) return json({ keys: [jwk] });
    if (href === `${issuer}/token`)
      return json({ id_token: idToken, token_type: "Bearer" });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  const sign = (
    claims: Record<string, unknown>,
    overrides: { issuer?: string; audience?: string; expiresIn?: string } = {},
  ) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(overrides.issuer ?? issuer)
      .setAudience(overrides.audience ?? config.clientId)
      .setSubject("subject-1")
      .setIssuedAt()
      .setExpirationTime(overrides.expiresIn ?? "5m")
      .sign(privateKey);
  return {
    config,
    requests,
    client: new OidcClient(config, fetchImpl),
    sign,
    setIdToken: (token: string) => {
      idToken = token;
    },
  };
}

describe("OIDC sign-in with a mocked issuer", () => {
  it("builds an authorization request with state, nonce and an S256 PKCE challenge", async () => {
    const idp = await mockedIssuer();
    const url = new URL(
      await idp.client.authorizationUrl({
        state: "state-1",
        nonce: "nonce-1",
        codeVerifier: "verifier-with-enough-entropy-0123456789abcdef",
      }),
    );
    expect(url.origin + url.pathname).toBe("https://id.example.test/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: "akp-console",
      redirect_uri: "https://akp.example.test/api/auth/oidc/callback",
      scope: "openid email profile",
      state: "state-1",
      nonce: "nonce-1",
      code_challenge: pkceChallenge(
        "verifier-with-enough-entropy-0123456789abcdef",
      ),
      code_challenge_method: "S256",
    });
  });

  it("exchanges the code with the PKCE verifier and returns the verified identity", async () => {
    const idp = await mockedIssuer();
    idp.setIdToken(
      await idp.sign({
        nonce: "nonce-1",
        email: "ana@example.test",
        email_verified: true,
      }),
    );
    const identity = await idp.client.completeSignIn({
      code: "code-1",
      codeVerifier: "verifier-1",
      nonce: "nonce-1",
    });
    expect(identity).toEqual({
      subject: "subject-1",
      email: "ana@example.test",
      emailVerified: true,
    });
    const tokenRequest = idp.requests.find((r) => r.url.endsWith("/token"))!;
    const body = new URLSearchParams(String(tokenRequest.init?.body));
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("code")).toBe("code-1");
    expect(body.get("code_verifier")).toBe("verifier-1");
    expect(body.get("client_secret")).toBeNull();
    expect(
      (tokenRequest.init?.headers as Record<string, string>).authorization,
    ).toBe(
      `Basic ${Buffer.from("akp-console:client-secret").toString("base64")}`,
    );
  });

  it("refuses an ID token whose nonce does not match", async () => {
    const idp = await mockedIssuer();
    idp.setIdToken(await idp.sign({ nonce: "other-nonce" }));
    await expect(
      idp.client.completeSignIn({
        code: "c",
        codeVerifier: "v",
        nonce: "nonce-1",
      }),
    ).rejects.toMatchObject({ reason: "ID_TOKEN_NONCE_MISMATCH" });
  });

  it("refuses an ID token without a nonce", async () => {
    const idp = await mockedIssuer();
    idp.setIdToken(await idp.sign({}));
    await expect(
      idp.client.verifyIdToken(await idp.sign({}), "n"),
    ).rejects.toBeInstanceOf(OidcSignInError);
  });

  it("refuses another audience, another issuer and an expired token", async () => {
    const idp = await mockedIssuer();
    await expect(
      idp.client.verifyIdToken(
        await idp.sign({ nonce: "n" }, { audience: "someone-else" }),
        "n",
      ),
    ).rejects.toMatchObject({ reason: "ID_TOKEN_CLAIM_AUD_INVALID" });
    await expect(
      idp.client.verifyIdToken(
        await idp.sign({ nonce: "n" }, { issuer: "https://evil.example.test" }),
        "n",
      ),
    ).rejects.toMatchObject({ reason: "ID_TOKEN_CLAIM_ISS_INVALID" });
    await expect(
      idp.client.verifyIdToken(
        await idp.sign({ nonce: "n" }, { expiresIn: "-5m" }),
        "n",
      ),
    ).rejects.toMatchObject({ reason: "ID_TOKEN_EXPIRED" });
  });

  it("refuses unsigned and HMAC-signed tokens", async () => {
    const idp = await mockedIssuer();
    const encode = (value: unknown) =>
      Buffer.from(JSON.stringify(value)).toString("base64url");
    const claims = {
      iss: idp.config.issuer,
      aud: idp.config.clientId,
      sub: "subject-1",
      nonce: "n",
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 300,
    };
    const unsigned = `${encode({ alg: "none" })}.${encode(claims)}.`;
    await expect(
      idp.client.verifyIdToken(unsigned, "n"),
    ).rejects.toBeInstanceOf(OidcSignInError);
    const hmac = await new SignJWT(claims)
      .setProtectedHeader({ alg: "HS256" })
      .sign(new TextEncoder().encode("client-secret-used-as-hmac-key-0123"));
    await expect(idp.client.verifyIdToken(hmac, "n")).rejects.toMatchObject({
      reason: "ID_TOKEN_ALGORITHM_REFUSED",
    });
  });

  it("refuses a provider whose discovery document names another issuer", async () => {
    const idp = await mockedIssuer({
      issuerInDiscovery: "https://evil.example.test",
    });
    await expect(
      idp.client.authorizationUrl({
        state: "s",
        nonce: "n",
        codeVerifier: "v",
      }),
    ).rejects.toMatchObject({ reason: "DISCOVERY_ISSUER_MISMATCH" });
  });
});
