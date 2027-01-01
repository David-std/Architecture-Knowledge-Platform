import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { SignJWT, exportJWK, generateKeyPair, type JWK } from "jose";
import YAML from "yaml";
import { governanceRouteAction } from "@akp/contracts";
import { Postgres, hashPassword, setLocalAccountPassword } from "@akp/postgres";

/**
 * Interactive Web sign-in (owner decision 2026-12-14): a Web session comes
 * only from a local account password or an OIDC identity provider, never
 * from an API token. The identity provider here is a local mock; no real
 * provider is contacted.
 */

const defaultSpace = "00000000-0000-0000-0000-000000000003";
const allowedDomain = "signin-integration.test";

let app: FastifyInstance;
let db: Postgres;
let idpServer: Server;
let issuer = "";

interface IssuedCode {
  nonce: string;
  codeChallenge: string;
  claims: Record<string, unknown>;
}
const idpCodes = new Map<string, IssuedCode>();
let idpPrivateKey: CryptoKey;
let idpJwk: JWK;

/** Minimal OIDC provider: discovery, JWKS, and a PKCE-checking token endpoint. */
async function startMockIdentityProvider(): Promise<void> {
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  idpPrivateKey = privateKey as CryptoKey;
  idpJwk = { ...(await exportJWK(publicKey)), kid: "mock-1", alg: "ES256" };
  idpServer = createServer((request, response) => {
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    const url = new URL(request.url ?? "/", issuer);
    if (url.pathname === "/.well-known/openid-configuration")
      return send(200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic"],
      });
    if (url.pathname === "/jwks") return send(200, { keys: [idpJwk] });
    if (url.pathname === "/token" && request.method === "POST") {
      let raw = "";
      request.on("data", (chunk) => (raw += chunk));
      request.on("end", async () => {
        const form = new URLSearchParams(raw);
        const expectedAuth = `Basic ${Buffer.from("akp-console:mock-client-secret").toString("base64")}`;
        if (request.headers.authorization !== expectedAuth)
          return send(401, { error: "invalid_client" });
        const issued = idpCodes.get(form.get("code") ?? "");
        idpCodes.delete(form.get("code") ?? "");
        const verifier = form.get("code_verifier") ?? "";
        if (
          !issued ||
          createHash("sha256").update(verifier).digest("base64url") !==
            issued.codeChallenge
        )
          return send(400, { error: "invalid_grant" });
        const idToken = await new SignJWT({
          nonce: issued.nonce,
          ...issued.claims,
        })
          .setProtectedHeader({ alg: "ES256", kid: "mock-1" })
          .setIssuer(issuer)
          .setAudience("akp-console")
          .setIssuedAt()
          .setExpirationTime("5m")
          .sign(idpPrivateKey);
        send(200, { id_token: idToken, token_type: "Bearer" });
      });
      return;
    }
    send(404, { error: "not_found" });
  });
  await new Promise<void>((resolve) =>
    idpServer.listen(0, "127.0.0.1", resolve),
  );
  const address = idpServer.address();
  if (!address || typeof address === "string")
    throw new Error("mock provider has no port");
  issuer = `http://127.0.0.1:${address.port}`;
}

/** What the provider does when the person authenticates at its login page. */
function authenticateAtProvider(
  authorizationUrl: string,
  claims: Record<string, unknown>,
  options: { nonceOverride?: string } = {},
): { code: string; state: string } {
  const url = new URL(authorizationUrl);
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  const code = randomUUID();
  idpCodes.set(code, {
    nonce: options.nonceOverride ?? url.searchParams.get("nonce")!,
    codeChallenge: url.searchParams.get("code_challenge")!,
    claims,
  });
  return { code, state: url.searchParams.get("state")! };
}

async function createPerson(
  role = "ARCHITECT",
): Promise<{ id: string; email: string; password: string }> {
  const id = randomUUID();
  const email = `person-${id}@${allowedDomain}`;
  await db.pool.query(
    "insert into users(id,email,display_name) values($1,$2,'Sign-in person')",
    [id, email],
  );
  await db.pool.query(
    "insert into memberships(user_id,space_id,role,path_prefix) values($1,$2,$3,null)",
    [id, defaultSpace, role],
  );
  const password = `pasaje largo ${randomUUID()}`;
  await setLocalAccountPassword(db, {
    email,
    passwordHash: await hashPassword(password),
  });
  return { id, email, password };
}

async function createApiToken(userId: string): Promise<string> {
  const token = `akp-signin-token-${randomUUID()}`;
  await db.pool.query(
    "insert into api_tokens(user_id,token_hash,label,scopes) values($1,$2,'sign-in proof',$3::jsonb)",
    [
      userId,
      createHash("sha256").update(token).digest("hex"),
      JSON.stringify({
        spaces: [
          {
            spaceId: defaultSpace,
            pathPrefix: null,
            permissions: [
              "knowledge:read",
              "source:read",
              "source:write",
              "knowledge:propose",
              "knowledge:review",
              "eval:run",
              "admin",
            ],
          },
        ],
      }),
    ],
  );
  return token;
}

function signIn(
  email: string,
  password: string,
  remoteAddress: string,
  extraHeaders: Record<string, string> = {},
) {
  return app.inject({
    method: "POST",
    url: "/v1/auth/sign-in/password",
    remoteAddress,
    headers: extraHeaders,
    payload: { email, password },
  });
}

function cookiesOf(response: LightMyRequestResponse): string[] {
  const header = response.headers["set-cookie"];
  return header ? ([] as string[]).concat(header) : [];
}

function sessionCookieOf(response: LightMyRequestResponse): string {
  const line = cookiesOf(response).find((value) =>
    value.startsWith("akp_session="),
  );
  if (!line) throw new Error("no session cookie");
  return line.split(";", 1)[0]!;
}

async function webSessionCount(userId: string): Promise<number> {
  const result = await db.pool.query<{ count: number }>(
    "select count(*)::int count from web_sessions where user_id=$1",
    [userId],
  );
  return result.rows[0]!.count;
}

let addressCounter = 0;
function freshAddress(): string {
  addressCounter += 1;
  return `198.51.100.${addressCounter}`;
}

beforeAll(async () => {
  if (!process.env.DATABASE_URL)
    throw new Error("DATABASE_URL is required for integration tests.");
  process.env.NODE_ENV = "test";
  db = new Postgres(process.env.DATABASE_URL);
  await startMockIdentityProvider();
  process.env.AKP_OIDC_ISSUER = issuer;
  process.env.AKP_OIDC_CLIENT_ID = "akp-console";
  process.env.AKP_OIDC_REDIRECT_URI =
    "http://127.0.0.1:3000/api/auth/oidc/callback";
  process.env.AKP_OIDC_CLIENT_SECRET_ENV = "AKP_TEST_OIDC_CLIENT_SECRET";
  process.env.AKP_TEST_OIDC_CLIENT_SECRET = "mock-client-secret";
  process.env.AKP_OIDC_ALLOWED_EMAIL_DOMAINS = allowedDomain;
  const module = await import("../src/server.js");
  app = module.buildServer();
  await app.ready();
}, 120_000);

afterAll(async () => {
  if (app) await app.close();
  if (db) await db.close();
  await new Promise<void>((resolve) => idpServer?.close(() => resolve()));
  for (const name of [
    "AKP_OIDC_ISSUER",
    "AKP_OIDC_CLIENT_ID",
    "AKP_OIDC_REDIRECT_URI",
    "AKP_OIDC_CLIENT_SECRET_ENV",
    "AKP_TEST_OIDC_CLIENT_SECRET",
    "AKP_OIDC_ALLOWED_EMAIL_DOMAINS",
  ])
    delete process.env[name];
});

describe("local account password sign-in", () => {
  it("opens an audited HttpOnly Web session with CSRF and idle/absolute timeouts", async () => {
    const person = await createPerson();
    const response = await signIn(
      person.email,
      person.password,
      freshAddress(),
    );
    expect(response.statusCode, response.body).toBe(201);
    const body = response.json();
    expect(body).toMatchObject({
      authenticationKind: "WEB_SESSION",
      authenticationMethod: "PASSWORD",
      idleTimeoutMinutes: 30,
    });
    const [sessionLine, csrfLine] = [
      cookiesOf(response).find((v) => v.startsWith("akp_session="))!,
      cookiesOf(response).find((v) => v.startsWith("akp_csrf="))!,
    ];
    expect(sessionLine).toMatch(/HttpOnly/u);
    expect(sessionLine).toMatch(/SameSite=Strict/u);
    expect(sessionLine).toMatch(/Max-Age=28800/u);
    expect(csrfLine).not.toMatch(/HttpOnly/u);

    const cookie = sessionCookieOf(response);
    const identity = await app.inject({
      method: "GET",
      url: "/v1/auth/session",
      headers: { cookie },
    });
    expect(identity.statusCode, identity.body).toBe(200);
    expect(identity.json().actor).toMatchObject({
      id: person.id,
      authenticationKind: "WEB_SESSION",
      principalKind: "HUMAN",
    });

    const row = await db.pool.query(
      `select authentication_method,idle_timeout_minutes,
              round(extract(epoch from expires_at-created_at)/60)::int minutes
         from web_sessions where id=$1`,
      [body.id],
    );
    expect(row.rows[0]).toEqual({
      authentication_method: "PASSWORD",
      idle_timeout_minutes: 30,
      minutes: 480,
    });
    const events = await db.pool.query(
      "select method,outcome,web_session_id from authentication_events where user_id=$1",
      [person.id],
    );
    expect(events.rows).toEqual([
      { method: "PASSWORD", outcome: "SUCCEEDED", web_session_id: body.id },
    ]);
    const audited = await db.pool.query(
      "select 1 from audit_events where action='web_session.create' and resource_id=$1 and actor_id=$2",
      [body.id, person.id],
    );
    expect(audited.rowCount).toBe(1);

    // CSRF: a session-authenticated write without the token is refused.
    const withoutCsrf = await app.inject({
      method: "POST",
      url: "/v1/auth/session/revoke",
      headers: { cookie },
      payload: {},
    });
    expect(withoutCsrf.statusCode).toBe(403);
    expect(withoutCsrf.json().code).toBe("CSRF_TOKEN_REQUIRED");
    const wrongCsrf = await app.inject({
      method: "POST",
      url: "/v1/auth/session/revoke",
      headers: { cookie, "x-csrf-token": "not-the-token" },
      payload: {},
    });
    expect(wrongCsrf.statusCode).toBe(403);

    // Idle timeout: unused for longer than the idle limit ends the session.
    await db.pool.query(
      "update web_sessions set last_seen_at=now()-interval '31 minutes' where id=$1",
      [body.id],
    );
    const idle = await app.inject({
      method: "GET",
      url: "/v1/auth/session",
      headers: { cookie },
    });
    expect(idle.statusCode).toBe(401);

    // Absolute timeout: a recently used session still ends at expires_at.
    const second = await signIn(person.email, person.password, freshAddress());
    expect(second.statusCode).toBe(201);
    await db.pool.query(
      "update web_sessions set expires_at=now()-interval '1 second' where id=$1",
      [second.json().id],
    );
    const expired = await app.inject({
      method: "GET",
      url: "/v1/auth/session",
      headers: { cookie: sessionCookieOf(second) },
    });
    expect(expired.statusCode).toBe(401);
  });

  it("refuses text that cannot be stored instead of failing", async () => {
    const refused = await app.inject({
      method: "POST",
      url: "/v1/auth/sign-in/password",
      payload: { email: "a\u0000b@example.test", password: "whatever" },
    });
    expect(refused.statusCode, refused.body).toBe(400);
    expect(refused.json()).toMatchObject({ code: "INVALID_TEXT" });
  });

  it("rotates the session: signing in again revokes the session the browser presented", async () => {
    const person = await createPerson();
    const first = await signIn(person.email, person.password, freshAddress());
    const firstCookie = sessionCookieOf(first);
    const second = await signIn(person.email, person.password, freshAddress(), {
      cookie: firstCookie,
    });
    expect(second.statusCode).toBe(201);
    expect(sessionCookieOf(second)).not.toBe(firstCookie);
    const old = await app.inject({
      method: "GET",
      url: "/v1/auth/session",
      headers: { cookie: firstCookie },
    });
    expect(old.statusCode).toBe(401);
    const current = await app.inject({
      method: "GET",
      url: "/v1/auth/session",
      headers: { cookie: sessionCookieOf(second) },
    });
    expect(current.statusCode).toBe(200);
  });

  it("answers an unknown account exactly like a wrong password, and throttles both alike", async () => {
    const person = await createPerson();
    const unknownEmail = `nobody-${randomUUID()}@${allowedDomain}`;
    const wrong = await signIn(
      person.email,
      "wrong password guess",
      freshAddress(),
    );
    const unknown = await signIn(
      unknownEmail,
      "wrong password guess",
      freshAddress(),
    );
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.body).toBe(unknown.body);
    expect(wrong.json()).toEqual({ code: "INVALID_CREDENTIALS" });
    expect(cookiesOf(wrong)).toEqual([]);

    // Four more failures each: the fifth locks both accounts the same way.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await signIn(person.email, "wrong password guess", freshAddress());
      await signIn(unknownEmail, "wrong password guess", freshAddress());
    }
    const lockedKnown = await signIn(
      person.email,
      person.password,
      freshAddress(),
    );
    const lockedUnknown = await signIn(
      unknownEmail,
      person.password,
      freshAddress(),
    );
    expect(lockedKnown.statusCode).toBe(429);
    expect(lockedUnknown.statusCode).toBe(429);
    expect(lockedKnown.json()).toEqual({
      code: "SIGN_IN_THROTTLED",
      retryAfterSeconds: expect.any(Number),
    });
    expect(Object.keys(lockedUnknown.json())).toEqual(
      Object.keys(lockedKnown.json()),
    );
    expect(Number(lockedKnown.headers["retry-after"])).toBeGreaterThan(0);
    expect(Number(lockedKnown.headers["retry-after"])).toBeLessThanOrEqual(30);

    const events = await db.pool.query<{
      outcome: string;
      reason: string | null;
    }>(
      "select outcome,reason from authentication_events where user_id=$1 order by id",
      [person.id],
    );
    expect(events.rows.filter((e) => e.outcome === "FAILED")).toHaveLength(5);
    expect(events.rows[0]?.reason).toBe("WRONG_PASSWORD");

    // The operator's password reset clears the lockout.
    const newPassword = `otra frase de paso ${randomUUID()}`;
    await setLocalAccountPassword(db, {
      email: person.email,
      passwordHash: await hashPassword(newPassword),
    });
    expect(
      (await signIn(person.email, newPassword, freshAddress())).statusCode,
    ).toBe(201);
  });

  it("throttles a client address that fails across many accounts", async () => {
    const person = await createPerson();
    const address = freshAddress();
    for (let attempt = 0; attempt < 20; attempt += 1)
      await signIn(
        `spray-${attempt}-${randomUUID()}@${allowedDomain}`,
        "guess guess guess",
        address,
      );
    const fromSprayer = await signIn(person.email, person.password, address);
    expect(fromSprayer.statusCode).toBe(429);
    const fromElsewhere = await signIn(
      person.email,
      person.password,
      freshAddress(),
    );
    expect(fromElsewhere.statusCode).toBe(201);
  });

  it("refuses a person without a local password, and malformed requests", async () => {
    const id = randomUUID();
    const email = `nopassword-${id}@${allowedDomain}`;
    await db.pool.query(
      "insert into users(id,email,display_name) values($1,$2,'No password')",
      [id, email],
    );
    const response = await signIn(
      email,
      "anything at all here",
      freshAddress(),
    );
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ code: "INVALID_CREDENTIALS" });
    const malformed = await app.inject({
      method: "POST",
      url: "/v1/auth/sign-in/password",
      remoteAddress: freshAddress(),
      payload: { email, password: "x".repeat(2000) },
    });
    expect(malformed.statusCode).toBe(400);
  });
});

describe("a person's API token never obtains a Web session", () => {
  it("is refused by the former exchange route with a clear code", async () => {
    const person = await createPerson("ADMIN");
    const token = await createApiToken(person.id);
    const exchange = await app.inject({
      method: "POST",
      url: "/v1/auth/session",
      headers: { authorization: `Bearer ${token}` },
      payload: { durationMinutes: 60 },
    });
    expect(exchange.statusCode).toBe(410);
    expect(exchange.json().code).toBe("WEB_SESSION_TOKEN_EXCHANGE_REMOVED");
    expect(cookiesOf(exchange)).toEqual([]);
    expect(await webSessionCount(person.id)).toBe(0);
  });

  it("is ignored by the sign-in routes, which need the person's own credentials", async () => {
    const person = await createPerson("ADMIN");
    const token = await createApiToken(person.id);
    const authorization = `Bearer ${token}`;
    const noPassword = await app.inject({
      method: "POST",
      url: "/v1/auth/sign-in/password",
      remoteAddress: freshAddress(),
      headers: { authorization },
      payload: { email: person.email },
    });
    expect(noPassword.statusCode).toBe(400);
    const tokenAsPassword = await app.inject({
      method: "POST",
      url: "/v1/auth/sign-in/password",
      remoteAddress: freshAddress(),
      headers: { authorization },
      payload: { email: person.email, password: token },
    });
    expect(tokenAsPassword.statusCode).toBe(401);
    const oidcCallback = await app.inject({
      method: "POST",
      url: "/v1/auth/oidc/callback",
      headers: { authorization },
      payload: { code: token, state: token, browserBinding: token },
    });
    expect(oidcCallback.statusCode).toBe(401);
    expect(await webSessionCount(person.id)).toBe(0);
  });

  it("cannot open a session nor run a governance action through any route in the API contract", async () => {
    const person = await createPerson("ADMIN");
    const token = await createApiToken(person.id);
    const contract = YAML.parse(
      await readFile(
        path.resolve(import.meta.dirname, "../../../contracts/openapi.yaml"),
        "utf8",
      ),
    ) as { paths: Record<string, Record<string, unknown>> };
    const attempted: string[] = [];
    let governanceRoutes = 0;
    for (const [route, operations] of Object.entries(contract.paths)) {
      if (!route.startsWith("/v1/")) continue;
      for (const method of Object.keys(operations)) {
        if (!["post", "put", "patch", "delete"].includes(method)) continue;
        const url = route.replace(/\{[^}]+\}/gu, () => randomUUID());
        const response = await app.inject({
          method: method.toUpperCase() as "POST",
          url,
          remoteAddress: freshAddress(),
          headers: {
            authorization: `Bearer ${token}`,
            "idempotency-key": randomUUID(),
          },
          payload: {},
        });
        attempted.push(`${method.toUpperCase()} ${route}`);
        expect(
          cookiesOf(response).some((value) => value.startsWith("akp_session=")),
          `${method.toUpperCase()} ${route} set a session cookie`,
        ).toBe(false);
        if (governanceRouteAction(method, url)) {
          governanceRoutes += 1;
          expect(response.statusCode, `${method} ${route}`).toBe(403);
          expect(response.json().code).toBe("PERSON_TOKEN_GOVERNANCE_DENIED");
          // The router decodes the path: the rule must see the same route.
          const encoded = await app.inject({
            method: method.toUpperCase() as "POST",
            url: url.replace(
              /^\/v1\/(.)/u,
              (_, letter: string) =>
                `/v1/%${letter.charCodeAt(0).toString(16)}`,
            ),
            remoteAddress: freshAddress(),
            headers: { authorization: `Bearer ${token}` },
            payload: {},
          });
          expect(encoded.statusCode, `${method} ${route} encoded`).toBe(403);
          expect(encoded.json().code).toBe("PERSON_TOKEN_GOVERNANCE_DENIED");
        }
      }
    }
    expect(attempted.length).toBeGreaterThan(50);
    expect(governanceRoutes).toBe(22);
    expect(await webSessionCount(person.id)).toBe(0);
    // Leave no replay records behind for other suites sharing the database.
    await db.pool.query("delete from idempotency_records where actor_id=$1", [
      person.id,
    ]);
  }, 300_000);

  it("is backed by the database: an active session must come from interactive sign-in", async () => {
    const person = await createPerson();
    await expect(
      db.pool.query(
        `insert into web_sessions(user_id,token_hash,csrf_hash,expires_at,authentication_method)
         values($1,$2,$2,now()+interval '1 hour','TOKEN_EXCHANGE')`,
        [person.id, createHash("sha256").update(randomUUID()).digest("hex")],
      ),
    ).rejects.toThrow(/web_sessions_interactive_sign_in/u);
  });
});

describe("OIDC sign-in with a mocked identity provider", () => {
  async function start(remoteAddress = freshAddress()) {
    const response = await app.inject({
      method: "POST",
      url: "/v1/auth/oidc/start",
      remoteAddress,
      payload: {},
    });
    expect(response.statusCode, response.body).toBe(201);
    return response.json() as {
      authorizationUrl: string;
      browserBinding: string;
    };
  }

  function callback(payload: Record<string, string>) {
    return app.inject({
      method: "POST",
      url: "/v1/auth/oidc/callback",
      remoteAddress: freshAddress(),
      payload,
    });
  }

  async function lastOidcFailure(): Promise<string | null> {
    const result = await db.pool.query<{ reason: string | null }>(
      "select reason from authentication_events where method='OIDC' order by id desc limit 1",
    );
    return result.rows[0]?.reason ?? null;
  }

  it("advertises the configured provider", async () => {
    const methods = await app.inject({
      method: "GET",
      url: "/v1/auth/methods",
    });
    expect(methods.json()).toEqual({
      password: { enabled: true },
      oidc: { enabled: true, displayName: "Proveedor de identidad" },
      signUp: { enabled: false },
    });
  });

  it("signs in an existing user by verified e-mail, links the subject, and refuses a replayed state", async () => {
    const person = await createPerson();
    const flow = await start();
    const subject = `sub-${randomUUID()}`;
    const { code, state } = authenticateAtProvider(flow.authorizationUrl, {
      sub: subject,
      email: person.email.toUpperCase(),
      email_verified: true,
    });
    const signedIn = await callback({
      code,
      state,
      browserBinding: flow.browserBinding,
    });
    expect(signedIn.statusCode, signedIn.body).toBe(201);
    expect(signedIn.json()).toMatchObject({ authenticationMethod: "OIDC" });
    const identity = await app.inject({
      method: "GET",
      url: "/v1/auth/session",
      headers: { cookie: sessionCookieOf(signedIn) },
    });
    expect(identity.json().actor.id).toBe(person.id);
    const link = await db.pool.query(
      "select user_id from user_identity_links where issuer=$1 and subject=$2",
      [issuer, subject],
    );
    expect(link.rows[0]?.user_id).toBe(person.id);

    const replay = await callback({
      code,
      state,
      browserBinding: flow.browserBinding,
    });
    expect(replay.statusCode).toBe(401);
    expect(await lastOidcFailure()).toBe("STATE_UNKNOWN_OR_USED");

    // A linked subject signs in even after its e-mail claim changes.
    const again = await start();
    const second = authenticateAtProvider(again.authorizationUrl, {
      sub: subject,
      email: `renamed-${randomUUID()}@elsewhere.test`,
      email_verified: false,
    });
    const linked = await callback({
      ...second,
      browserBinding: again.browserBinding,
    });
    expect(linked.statusCode).toBe(201);
  });

  it("refuses a callback from another browser (binding mismatch)", async () => {
    const person = await createPerson();
    const flow = await start();
    const { code, state } = authenticateAtProvider(flow.authorizationUrl, {
      sub: `sub-${randomUUID()}`,
      email: person.email,
      email_verified: true,
    });
    const response = await callback({
      code,
      state,
      browserBinding: "attacker-browser-binding",
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ code: "OIDC_SIGN_IN_FAILED" });
    expect(await lastOidcFailure()).toBe("BROWSER_BINDING_MISMATCH");
    expect(await webSessionCount(person.id)).toBe(0);
  });

  it("refuses an ID token whose nonce is not the one sent", async () => {
    const person = await createPerson();
    const flow = await start();
    const { code, state } = authenticateAtProvider(
      flow.authorizationUrl,
      { sub: `sub-${randomUUID()}`, email: person.email, email_verified: true },
      { nonceOverride: "replayed-nonce" },
    );
    const response = await callback({
      code,
      state,
      browserBinding: flow.browserBinding,
    });
    expect(response.statusCode).toBe(401);
    expect(await lastOidcFailure()).toBe("ID_TOKEN_NONCE_MISMATCH");
  });

  it("never maps an unverified or foreign e-mail, and never creates users", async () => {
    const person = await createPerson();
    const usersBefore = await db.pool.query(
      "select count(*)::int c from users",
    );
    for (const claims of [
      { email: person.email, email_verified: false },
      { email: `stranger@other-domain.test`, email_verified: true },
      {
        email: `unknown-${randomUUID()}@${allowedDomain}`,
        email_verified: true,
      },
    ]) {
      const flow = await start();
      const issued = authenticateAtProvider(flow.authorizationUrl, {
        sub: `sub-${randomUUID()}`,
        ...claims,
      });
      const response = await callback({
        ...issued,
        browserBinding: flow.browserBinding,
      });
      expect(response.statusCode).toBe(401);
      expect(await lastOidcFailure()).toBe("ACCOUNT_NOT_MAPPED");
    }
    const usersAfter = await db.pool.query("select count(*)::int c from users");
    expect(usersAfter.rows[0].c).toBe(usersBefore.rows[0].c);
    expect(await webSessionCount(person.id)).toBe(0);
  });
});
