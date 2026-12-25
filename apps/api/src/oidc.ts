import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  createLocalJWKSet,
  jwtVerify,
  type JSONWebKeySet,
  type JWTPayload,
} from "jose";
import {
  isAcceptableProviderUrl,
  type OidcConfig,
} from "./web-sign-in-config.js";

/**
 * OpenID Connect sign-in for the Web console: authorization code flow with
 * PKCE (S256), a single-use state bound to the browser that started it, and a
 * nonce checked in the ID token. The provider is found by generic issuer
 * discovery; nothing here is specific to one identity provider.
 */

export class OidcSignInError extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

interface ProviderMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  token_endpoint_auth_methods_supported?: string[];
  code_challenge_methods_supported?: string[];
}

export interface OidcIdentity {
  subject: string;
  email: string | null;
  emailVerified: boolean;
}

/** Algorithms accepted for ID tokens; `none` and HMAC are never accepted. */
export const OIDC_ID_TOKEN_ALGORITHMS = [
  "RS256",
  "PS256",
  "ES256",
  "EdDSA",
] as const;

const PROVIDER_TIMEOUT_MS = 10_000;

export function randomUrlToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** RFC 7636 S256 code challenge. */
export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function constantTimeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export class OidcClient {
  private metadata: Promise<ProviderMetadata> | null = null;
  private keys: JSONWebKeySet | null = null;

  constructor(
    readonly config: OidcConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async getJson(url: string, init?: RequestInit): Promise<unknown> {
    const response = await this.fetchImpl(url, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      headers: { accept: "application/json", ...(init?.headers ?? {}) },
    });
    if (!response.ok)
      throw new OidcSignInError(`PROVIDER_HTTP_${response.status}`);
    return response.json();
  }

  /** Issuer discovery, validated and cached; retried after a failure. */
  discover(): Promise<ProviderMetadata> {
    this.metadata ??= (async () => {
      const base = this.config.issuer.replace(/\/+$/u, "");
      const document = (await this.getJson(
        `${base}/.well-known/openid-configuration`,
      )) as Partial<ProviderMetadata>;
      if (document.issuer !== this.config.issuer)
        throw new OidcSignInError("DISCOVERY_ISSUER_MISMATCH");
      for (const key of [
        "authorization_endpoint",
        "token_endpoint",
        "jwks_uri",
      ] as const)
        if (!isAcceptableProviderUrl(document[key]))
          throw new OidcSignInError(`DISCOVERY_${key.toUpperCase()}_INVALID`);
      if (
        document.code_challenge_methods_supported &&
        !document.code_challenge_methods_supported.includes("S256")
      )
        throw new OidcSignInError("DISCOVERY_PKCE_S256_UNSUPPORTED");
      return document as ProviderMetadata;
    })().catch((error: unknown) => {
      this.metadata = null;
      throw error;
    });
    return this.metadata;
  }

  /** The provider URL that starts a sign-in for one state, nonce and verifier. */
  async authorizationUrl(input: {
    state: string;
    nonce: string;
    codeVerifier: string;
  }): Promise<string> {
    const metadata = await this.discover();
    const url = new URL(metadata.authorization_endpoint);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", this.config.clientId);
    url.searchParams.set("redirect_uri", this.config.redirectUri);
    url.searchParams.set("scope", this.config.scopes);
    url.searchParams.set("state", input.state);
    url.searchParams.set("nonce", input.nonce);
    url.searchParams.set("code_challenge", pkceChallenge(input.codeVerifier));
    url.searchParams.set("code_challenge_method", "S256");
    return url.toString();
  }

  /** Exchanges the authorization code and returns the verified identity. */
  async completeSignIn(input: {
    code: string;
    codeVerifier: string;
    nonce: string;
  }): Promise<OidcIdentity> {
    const metadata = await this.discover();
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code: input.code,
      redirect_uri: this.config.redirectUri,
      code_verifier: input.codeVerifier,
      client_id: this.config.clientId,
    });
    const headers: Record<string, string> = {
      "content-type": "application/x-www-form-urlencoded",
    };
    if (this.config.clientSecret) {
      const methods = metadata.token_endpoint_auth_methods_supported;
      if (methods && !methods.includes("client_secret_basic")) {
        body.set("client_secret", this.config.clientSecret);
      } else {
        const encode = (value: string) =>
          encodeURIComponent(value).replace(/%20/gu, "+");
        headers.authorization = `Basic ${Buffer.from(
          `${encode(this.config.clientId)}:${encode(this.config.clientSecret)}`,
        ).toString("base64")}`;
      }
    }
    const tokens = (await this.getJson(metadata.token_endpoint, {
      method: "POST",
      headers,
      body,
    })) as { id_token?: unknown };
    if (typeof tokens.id_token !== "string")
      throw new OidcSignInError("TOKEN_RESPONSE_WITHOUT_ID_TOKEN");
    return this.verifyIdToken(tokens.id_token, input.nonce);
  }

  private async jwks(refresh: boolean): Promise<JSONWebKeySet> {
    if (!this.keys || refresh) {
      const metadata = await this.discover();
      const document = (await this.getJson(metadata.jwks_uri)) as JSONWebKeySet;
      if (!Array.isArray(document?.keys))
        throw new OidcSignInError("JWKS_INVALID");
      this.keys = document;
    }
    return this.keys;
  }

  /** Verifies signature, issuer, audience, lifetime and nonce of an ID token. */
  async verifyIdToken(idToken: string, nonce: string): Promise<OidcIdentity> {
    const verify = async (refresh: boolean) =>
      jwtVerify(idToken, createLocalJWKSet(await this.jwks(refresh)), {
        issuer: this.config.issuer,
        audience: this.config.clientId,
        algorithms: [...OIDC_ID_TOKEN_ALGORITHMS],
        clockTolerance: 60,
        requiredClaims: ["sub", "exp", "iat", "nonce"],
      });
    let payload: JWTPayload;
    try {
      payload = (await verify(false)).payload;
    } catch (error) {
      // A rotated signing key: fetch the key set once more, then give up.
      if ((error as { code?: string })?.code !== "ERR_JWKS_NO_MATCHING_KEY")
        throw new OidcSignInError(idTokenFailure(error));
      try {
        payload = (await verify(true)).payload;
      } catch (retryError) {
        throw new OidcSignInError(idTokenFailure(retryError));
      }
    }
    if (
      typeof payload.nonce !== "string" ||
      !constantTimeEqual(payload.nonce, nonce)
    )
      throw new OidcSignInError("ID_TOKEN_NONCE_MISMATCH");
    if (
      Array.isArray(payload.aud) &&
      payload.aud.length > 1 &&
      payload.azp !== this.config.clientId
    )
      throw new OidcSignInError("ID_TOKEN_AZP_MISMATCH");
    if (typeof payload.sub !== "string" || !payload.sub)
      throw new OidcSignInError("ID_TOKEN_SUBJECT_MISSING");
    return {
      subject: payload.sub,
      email: typeof payload.email === "string" ? payload.email : null,
      emailVerified: payload.email_verified === true,
    };
  }
}

function idTokenFailure(error: unknown): string {
  const code = (error as { code?: string })?.code;
  const claim = (error as { claim?: string })?.claim;
  if (code === "ERR_JWT_CLAIM_VALIDATION_FAILED" && claim)
    return `ID_TOKEN_CLAIM_${claim.toUpperCase()}_INVALID`;
  if (code === "ERR_JWT_EXPIRED") return "ID_TOKEN_EXPIRED";
  if (code === "ERR_JOSE_ALG_NOT_ALLOWED") return "ID_TOKEN_ALGORITHM_REFUSED";
  if (code === "ERR_JWS_SIGNATURE_VERIFICATION_FAILED")
    return "ID_TOKEN_SIGNATURE_INVALID";
  if (code === "ERR_JWKS_NO_MATCHING_KEY") return "ID_TOKEN_KEY_UNKNOWN";
  return "ID_TOKEN_INVALID";
}

/** Whether a verified e-mail falls inside the configured domains. */
export function emailDomainAllowed(
  email: string,
  allowedDomains: readonly string[],
): boolean {
  const at = email.lastIndexOf("@");
  if (at < 1) return false;
  const domain = email.slice(at + 1).toLowerCase();
  return allowedDomains.includes(domain);
}
