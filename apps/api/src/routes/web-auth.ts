import { createHash, randomBytes } from "node:crypto";
import { signUpIsOpen } from "./organizations.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  clearSignInFailures,
  consumeOidcSignInRequest,
  createOidcSignInRequest,
  createWebSession,
  findSignInAccount,
  findUserByIdentity,
  findUserIdByEmail,
  linkUserIdentity,
  normalizeAccountEmail,
  recordAuthenticationEvent,
  recordSignInFailure,
  revokeWebSession,
  revokeWebSessionByTokenHash,
  signInRetryAfterSeconds,
  signInSubjectHash,
  verifyPassword,
  type Postgres,
  type WebSessionAuthenticationMethod,
} from "@akp/postgres";
import {
  actorOf,
  audit,
  auditSignedInPerson,
  personTokenGovernanceAllowedFor,
  membershipScopesForUser,
} from "../auth.js";
import {
  OidcClient,
  OidcSignInError,
  constantTimeEqual,
  emailDomainAllowed,
  randomUrlToken,
  sha256Hex,
} from "../oidc.js";
import {
  webSignInConfigFromEnv,
  type WebSignInConfig,
} from "../web-sign-in-config.js";

/** Error code for the removed exchange of an API token for a Web session. */
export const WEB_SESSION_TOKEN_EXCHANGE_REMOVED =
  "WEB_SESSION_TOKEN_EXCHANGE_REMOVED";

const OIDC_REQUEST_TTL_SECONDS = 600;
const MAX_EMAIL_LENGTH = 320;
const MAX_PASSWORD_BYTES = 1024;

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Attributes of every session cookie the API sets. */
export function sessionCookie(
  name: "akp_session" | "akp_csrf",
  value: string,
  maxAgeSeconds: number,
  secure: boolean,
): string {
  return [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    `Max-Age=${maxAgeSeconds}`,
    "SameSite=Strict",
    // The CSRF token is read by the Web console's server code and sent back
    // as X-CSRF-Token; the session token never leaves the HTTP layer.
    name === "akp_session" ? "HttpOnly" : "",
    secure ? "Secure" : "",
  ]
    .filter(Boolean)
    .join("; ");
}

function presentedSessionToken(request: FastifyRequest): string {
  const header = request.headers.cookie;
  if (!header) return "";
  for (const part of header.split(";")) {
    const [name, ...rest] = part.split("=");
    if (name?.trim() !== "akp_session") continue;
    try {
      return decodeURIComponent(rest.join("=").trim());
    } catch {
      return "";
    }
  }
  return "";
}

function stringField(body: unknown, field: string): string | null {
  if (!body || typeof body !== "object") return null;
  const value = (body as Record<string, unknown>)[field];
  return typeof value === "string" ? value : null;
}

export function registerWebAuthRoutes(
  app: FastifyInstance,
  db: Postgres,
  config: WebSignInConfig = webSignInConfigFromEnv(),
): void {
  const oidc = config.oidc ? new OidcClient(config.oidc) : null;

  const secureCookies = (request: FastifyRequest) =>
    config.forceSecureCookies || request.protocol === "https";

  /**
   * Opens a Web session for a person who just signed in interactively. A
   * session the browser presented is revoked first (rotation), so a sign-in
   * never keeps an earlier session alive.
   */
  async function openSession(
    request: FastifyRequest,
    reply: FastifyReply,
    person: { id: string; principalId: string | null },
    method: WebSessionAuthenticationMethod,
    accountHash: string | null,
  ) {
    const previous = presentedSessionToken(request);
    if (previous) await revokeWebSessionByTokenHash(db, hash(previous));
    const sessionToken = randomBytes(32).toString("base64url");
    const csrfToken = randomBytes(32).toString("base64url");
    const scopes = await membershipScopesForUser(db, person.id);
    const { absoluteMinutes, idleMinutes } = config.timeouts;
    const session = await createWebSession(db, {
      userId: person.id,
      tokenHash: hash(sessionToken),
      csrfHash: hash(csrfToken),
      durationMinutes: absoluteMinutes,
      idleTimeoutMinutes: idleMinutes,
      authenticationMethod: method,
      userAgent: request.headers["user-agent"] ?? null,
      remoteAddress: request.ip,
      scopesJson: JSON.stringify(scopes),
    });
    const maxAge = absoluteMinutes * 60;
    const secure = secureCookies(request);
    reply.header("set-cookie", [
      sessionCookie("akp_session", sessionToken, maxAge, secure),
      sessionCookie("akp_csrf", csrfToken, maxAge, secure),
    ]);
    await recordAuthenticationEvent(db, {
      method,
      outcome: "SUCCEEDED",
      userId: person.id,
      accountHash,
      webSessionId: session.id,
      remoteAddress: request.ip,
      userAgent: request.headers["user-agent"] ?? null,
    });
    await auditSignedInPerson(
      db,
      request,
      {
        id: person.id,
        principalId: person.principalId,
        spaceIds: [...new Set(scopes.spaces.map((scope) => scope.spaceId))],
      },
      "web_session.create",
      "web_session",
      session.id,
      { authenticationMethod: method },
    );
    return reply.code(201).send({
      id: session.id,
      expiresAt: session.expires_at,
      idleTimeoutMinutes: idleMinutes,
      csrfToken,
      authenticationKind: "WEB_SESSION",
      authenticationMethod: method,
    });
  }

  app.get("/v1/auth/methods", async () => ({
    password: { enabled: true },
    oidc: config.oidc
      ? { enabled: true, displayName: config.oidc.displayName }
      : { enabled: false },
    signUp: { enabled: signUpIsOpen() },
  }));

  app.post("/v1/auth/sign-in/password", async (request, reply) => {
    const email = stringField(request.body, "email");
    const password = stringField(request.body, "password");
    if (
      !email ||
      !password ||
      email.length > MAX_EMAIL_LENGTH ||
      Buffer.byteLength(password) > MAX_PASSWORD_BYTES
    )
      return reply.code(400).send({ code: "SIGN_IN_REQUEST_INVALID" });
    const normalizedEmail = normalizeAccountEmail(email);
    const accountHash = signInSubjectHash("ACCOUNT", normalizedEmail);
    const addressHash = signInSubjectHash("ADDRESS", request.ip);
    const attempt = {
      method: "PASSWORD" as const,
      accountHash,
      remoteAddress: request.ip,
      userAgent: request.headers["user-agent"] ?? null,
    };
    // The account is throttled by the hash of the address typed, whether or
    // not it exists, so a lockout reveals nothing about the account.
    const retryAfter = await signInRetryAfterSeconds(db, [
      { scope: "ACCOUNT", subjectHash: accountHash },
      { scope: "ADDRESS", subjectHash: addressHash },
    ]);
    if (retryAfter > 0) {
      await recordAuthenticationEvent(db, { ...attempt, outcome: "THROTTLED" });
      return reply
        .code(429)
        .header("retry-after", String(retryAfter))
        .send({ code: "SIGN_IN_THROTTLED", retryAfterSeconds: retryAfter });
    }
    const account = await findSignInAccount(db, normalizedEmail);
    // Always one full scrypt derivation, against a dummy hash when there is
    // no account or no password, so timing does not reveal either.
    const matches = await verifyPassword(password, account?.passwordHash);
    const failure = !account
      ? "UNKNOWN_ACCOUNT"
      : !account.passwordHash
        ? "NO_LOCAL_PASSWORD"
        : !matches
          ? "WRONG_PASSWORD"
          : !account.principalId
            ? "PRINCIPAL_INACTIVE"
            : null;
    if (failure || !account) {
      await recordSignInFailure(db, "ACCOUNT", accountHash);
      await recordSignInFailure(db, "ADDRESS", addressHash);
      await recordAuthenticationEvent(db, {
        ...attempt,
        outcome: "FAILED",
        reason: failure,
        userId: account?.id ?? null,
      });
      return reply.code(401).send({ code: "INVALID_CREDENTIALS" });
    }
    await clearSignInFailures(db, "ACCOUNT", accountHash);
    return openSession(
      request,
      reply,
      { id: account.id, principalId: account.principalId },
      "PASSWORD",
      accountHash,
    );
  });

  app.post("/v1/auth/oidc/start", async (request, reply) => {
    if (!oidc) return reply.code(404).send({ code: "OIDC_NOT_CONFIGURED" });
    const state = randomUrlToken();
    const nonce = randomUrlToken();
    const codeVerifier = randomUrlToken(48);
    const browserBinding = randomUrlToken();
    let authorizationUrl: string;
    try {
      authorizationUrl = await oidc.authorizationUrl({
        state,
        nonce,
        codeVerifier,
      });
    } catch (error) {
      request.log.warn(
        { reason: error instanceof OidcSignInError ? error.reason : "ERROR" },
        "OIDC discovery failed",
      );
      return reply.code(502).send({ code: "OIDC_PROVIDER_UNAVAILABLE" });
    }
    await createOidcSignInRequest(db, {
      stateHash: sha256Hex(state),
      browserBindingHash: sha256Hex(browserBinding),
      nonce,
      codeVerifier,
      ttlSeconds: OIDC_REQUEST_TTL_SECONDS,
    });
    return reply.code(201).send({
      authorizationUrl,
      browserBinding,
      expiresInSeconds: OIDC_REQUEST_TTL_SECONDS,
    });
  });

  app.post("/v1/auth/oidc/callback", async (request, reply) => {
    if (!oidc || !config.oidc)
      return reply.code(404).send({ code: "OIDC_NOT_CONFIGURED" });
    const code = stringField(request.body, "code");
    const state = stringField(request.body, "state");
    const browserBinding = stringField(request.body, "browserBinding");
    const attempt = {
      method: "OIDC" as const,
      remoteAddress: request.ip,
      userAgent: request.headers["user-agent"] ?? null,
    };
    const fail = async (reason: string, userId: string | null = null) => {
      await recordAuthenticationEvent(db, {
        ...attempt,
        outcome: "FAILED",
        reason,
        userId,
      });
      return reply.code(401).send({ code: "OIDC_SIGN_IN_FAILED" });
    };
    if (!code || !state || !browserBinding || code.length > 4096)
      return fail("CALLBACK_INCOMPLETE");
    const pending = await consumeOidcSignInRequest(db, sha256Hex(state));
    if (!pending) return fail("STATE_UNKNOWN_OR_USED");
    if (
      !constantTimeEqual(pending.browserBindingHash, sha256Hex(browserBinding))
    )
      return fail("BROWSER_BINDING_MISMATCH");
    let identity;
    try {
      identity = await oidc.completeSignIn({
        code,
        codeVerifier: pending.codeVerifier,
        nonce: pending.nonce,
      });
    } catch (error) {
      return fail(
        error instanceof OidcSignInError ? error.reason : "PROVIDER_ERROR",
      );
    }
    const issuer = config.oidc.issuer;
    let userId = await findUserByIdentity(db, issuer, identity.subject);
    if (!userId) {
      // An unlinked subject maps to an existing user only through a verified
      // e-mail in an allowed domain; users are never created here.
      if (
        !identity.email ||
        !identity.emailVerified ||
        !emailDomainAllowed(identity.email, config.oidc.allowedEmailDomains)
      )
        return fail("ACCOUNT_NOT_MAPPED");
      const byEmail = await findUserIdByEmail(db, identity.email);
      if (!byEmail) return fail("ACCOUNT_NOT_MAPPED");
      const link = await linkUserIdentity(db, {
        issuer,
        subject: identity.subject,
        userId: byEmail,
      });
      userId = link.userId;
    }
    const principal = await db.pool.query<{ id: string }>(
      `select id from principals
        where user_id=$1 and kind='HUMAN' and state='ACTIVE'
        order by created_at limit 1`,
      [userId],
    );
    if (!principal.rows[0]) return fail("PRINCIPAL_INACTIVE", userId);
    return openSession(
      request,
      reply,
      { id: userId, principalId: principal.rows[0].id },
      "OIDC",
      null,
    );
  });

  // Owner decision 2026-12-14: an API token never creates a Web session. The
  // former exchange route answers every caller with the same refusal.
  app.post("/v1/auth/session", async (request, reply) => {
    await recordAuthenticationEvent(db, {
      method: "TOKEN_EXCHANGE",
      outcome: "REJECTED",
      reason: "TOKEN_EXCHANGE_REMOVED",
      remoteAddress: request.ip,
      userAgent: request.headers["user-agent"] ?? null,
    });
    return reply.code(410).send({
      code: WEB_SESSION_TOKEN_EXCHANGE_REMOVED,
      detail:
        "A Web session is opened only by signing in to the Web console " +
        "(local account password or the configured identity provider). " +
        "API tokens remain for programmatic access.",
    });
  });

  app.get("/v1/auth/session", async (request) => {
    const actor = actorOf(request);
    // Whether this person's API token may run governance actions under the
    // team policy; clients (the MCP server) apply the same rule before a call.
    const personTokenGovernanceAllowed = actor
      ? await personTokenGovernanceAllowedFor(db, actor)
      : false;
    return {
      authenticated: true,
      actor: actor
        ? {
            id: actor.id,
            email: actor.email,
            roles: actor.roles,
            spaceIds: actor.spaceIds,
            authenticationKind: actor.authenticationKind,
            principalId: actor.principalId,
            principalKind: actor.principalKind,
            parentPrincipalId: actor.parentPrincipalId,
            principalSessionId: actor.principalSessionId,
            principalVaultId: actor.principalVaultId,
            principalAllowedActions: actor.principalAllowedActions,
            principalPolicyRevision: actor.principalPolicyRevision,
            personTokenGovernanceAllowed,
          }
        : null,
    };
  });

  app.post("/v1/auth/session/revoke", async (request, reply) => {
    const actor = actorOf(request);
    if (!actor?.sessionId) {
      return reply.code(409).send({ code: "WEB_SESSION_REQUIRED" });
    }
    await revokeWebSession(db, actor.sessionId);
    const secure = secureCookies(request);
    reply.header("set-cookie", [
      sessionCookie("akp_session", "", 0, secure),
      sessionCookie("akp_csrf", "", 0, secure),
    ]);
    await audit(
      db,
      request,
      "web_session.revoke",
      "web_session",
      actor.sessionId,
    );
    return { id: actor.sessionId, status: "REVOKED" };
  });
}
