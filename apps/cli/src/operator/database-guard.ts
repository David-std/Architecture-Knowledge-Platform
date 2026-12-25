/**
 * The operator entry point acts with the database credential itself, below the
 * API's authentication, membership and path-scope checks. It therefore accepts
 * only an explicit DATABASE_URL and, by default, only the node's own loopback
 * or local-socket database. Reaching any other host requires the explicit
 * `--allow-remote-database` acknowledgement (for example a compose service
 * name on the node's private network).
 */
export class OperatorGuardError extends Error {
  constructor(
    readonly code:
      | "OPERATOR_DATABASE_URL_REQUIRED"
      | "OPERATOR_DATABASE_URL_INVALID"
      | "OPERATOR_REMOTE_DATABASE_REFUSED",
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "OperatorGuardError";
  }
}

export interface OperatorDatabaseTarget {
  databaseUrl: string;
  /** Host, socket directory or "local-socket"; never the credentials. */
  host: string;
  database: string;
  loopback: boolean;
}

function isLoopbackHost(host: string): boolean {
  const normalized = host.replace(/^\[|\]$/gu, "").toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "::1" ||
    /^127(?:\.\d{1,3}){3}$/u.test(normalized)
  );
}

/**
 * Resolves and checks the operator database target. Never returns or logs the
 * password: callers report `host` and `database` only.
 */
export function resolveOperatorDatabase(
  environment: Record<string, string | undefined>,
  options: { allowRemoteDatabase?: boolean } = {},
): OperatorDatabaseTarget {
  const databaseUrl = environment.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new OperatorGuardError(
      "OPERATOR_DATABASE_URL_REQUIRED",
      "set DATABASE_URL to the node's PostgreSQL database (copy .env.example to .env).",
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new OperatorGuardError(
      "OPERATOR_DATABASE_URL_INVALID",
      "DATABASE_URL is not a URL.",
    );
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new OperatorGuardError(
      "OPERATOR_DATABASE_URL_INVALID",
      "DATABASE_URL must use the postgres:// or postgresql:// scheme.",
    );
  }
  const socketHost = parsed.searchParams.get("host");
  const host = parsed.hostname || socketHost || "local-socket";
  const loopback = parsed.hostname
    ? isLoopbackHost(parsed.hostname)
    : !socketHost || socketHost.startsWith("/");
  if (!loopback && !options.allowRemoteDatabase) {
    throw new OperatorGuardError(
      "OPERATOR_REMOTE_DATABASE_REFUSED",
      `DATABASE_URL points at ${host}, not this node's loopback database. Pass --allow-remote-database to act on it deliberately.`,
    );
  }
  return {
    databaseUrl,
    host,
    database: decodeURIComponent(parsed.pathname.replace(/^\//u, "")),
    loopback,
  };
}
