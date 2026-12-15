/**
 * Web sign-in configuration. A Web (human) session is created only by an
 * interactive sign-in: a local account password, or an OIDC identity
 * provider when one is configured. Nothing here is enabled by an API token.
 */

export interface WebSessionTimeouts {
  /** Absolute lifetime of a session, whatever its use. */
  absoluteMinutes: number;
  /** A session unused for this long ends. */
  idleMinutes: number;
}

export interface OidcConfig {
  issuer: string;
  clientId: string;
  /** Read from the environment variable named by AKP_OIDC_CLIENT_SECRET_ENV. */
  clientSecret: string | null;
  /** The Web console's callback, e.g. https://akp.example/api/auth/oidc/callback */
  redirectUri: string;
  scopes: string;
  /** Verified e-mail domains whose addresses map to existing users. */
  allowedEmailDomains: string[];
  displayName: string;
}

export interface WebSignInConfig {
  timeouts: WebSessionTimeouts;
  oidc: OidcConfig | null;
  /** Add Secure to session cookies even when the request is not HTTPS. */
  forceSecureCookies: boolean;
}

export class WebSignInConfigError extends Error {}

function boundedInteger(
  raw: string | undefined,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max)
    throw new WebSignInConfigError(
      `${name} must be an integer between ${min} and ${max}`,
    );
  return value;
}

/** True for http://localhost or a loopback address, allowed for local tests. */
function isLoopbackHttp(url: URL): boolean {
  return (
    url.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  );
}

function requireUrl(raw: string, name: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new WebSignInConfigError(`${name} must be an absolute URL`);
  }
  if (url.protocol !== "https:" && !isLoopbackHttp(url))
    throw new WebSignInConfigError(
      `${name} must use https (plain http is accepted only on loopback)`,
    );
  if (url.username || url.password || url.hash)
    throw new WebSignInConfigError(
      `${name} must not carry credentials or a fragment`,
    );
  return url;
}

/** Whether a URL is acceptable for an identity provider endpoint. */
export function isAcceptableProviderUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || isLoopbackHttp(url);
  } catch {
    return false;
  }
}

/** Reads and validates the configuration; throws on a partial OIDC setup. */
export function webSignInConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): WebSignInConfig {
  const absoluteMinutes = boundedInteger(
    env.AKP_WEB_SESSION_ABSOLUTE_MINUTES,
    "AKP_WEB_SESSION_ABSOLUTE_MINUTES",
    480,
    5,
    720,
  );
  const idleMinutes = boundedInteger(
    env.AKP_WEB_SESSION_IDLE_MINUTES,
    "AKP_WEB_SESSION_IDLE_MINUTES",
    Math.min(30, absoluteMinutes),
    5,
    absoluteMinutes,
  );
  return {
    timeouts: { absoluteMinutes, idleMinutes },
    oidc: oidcConfigFromEnv(env),
    forceSecureCookies:
      env.AKP_COOKIE_SECURE === "true" || env.NODE_ENV === "production",
  };
}

/** OIDC is off unless AKP_OIDC_ISSUER is set; then every field must be valid. */
export function oidcConfigFromEnv(env: NodeJS.ProcessEnv): OidcConfig | null {
  const issuer = env.AKP_OIDC_ISSUER?.trim();
  if (!issuer) return null;
  requireUrl(issuer, "AKP_OIDC_ISSUER");
  const clientId = env.AKP_OIDC_CLIENT_ID?.trim();
  if (!clientId)
    throw new WebSignInConfigError(
      "AKP_OIDC_CLIENT_ID is required when AKP_OIDC_ISSUER is set",
    );
  const redirectUri = env.AKP_OIDC_REDIRECT_URI?.trim();
  if (!redirectUri)
    throw new WebSignInConfigError(
      "AKP_OIDC_REDIRECT_URI is required when AKP_OIDC_ISSUER is set",
    );
  requireUrl(redirectUri, "AKP_OIDC_REDIRECT_URI");
  const secretName = env.AKP_OIDC_CLIENT_SECRET_ENV?.trim();
  let clientSecret: string | null = null;
  if (secretName) {
    if (!/^[A-Z_][A-Z0-9_]*$/u.test(secretName))
      throw new WebSignInConfigError(
        "AKP_OIDC_CLIENT_SECRET_ENV must name an environment variable",
      );
    clientSecret = env[secretName] ?? "";
    if (!clientSecret)
      throw new WebSignInConfigError(
        `${secretName} (named by AKP_OIDC_CLIENT_SECRET_ENV) is empty`,
      );
  }
  const scopes = (env.AKP_OIDC_SCOPES?.trim() || "openid email profile")
    .split(/\s+/u)
    .filter(Boolean);
  if (!scopes.includes("openid"))
    throw new WebSignInConfigError("AKP_OIDC_SCOPES must include openid");
  const allowedEmailDomains = (env.AKP_OIDC_ALLOWED_EMAIL_DOMAINS ?? "")
    .split(",")
    .map((domain) => domain.trim().toLowerCase())
    .filter(Boolean);
  return {
    issuer,
    clientId,
    clientSecret,
    redirectUri,
    scopes: scopes.join(" "),
    allowedEmailDomains,
    displayName: env.AKP_OIDC_DISPLAY_NAME?.trim() || "Proveedor de identidad",
  };
}
