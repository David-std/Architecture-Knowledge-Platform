import { createHash } from "node:crypto";

const PERMISSIONS = new Set([
  "knowledge:read",
  "source:read",
  "source:write",
  "knowledge:propose",
  "knowledge:curate",
  "knowledge:review",
  "eval:run",
  "admin",
]);

// PostgreSQL's uuid type accepts the complete 128-bit UUID space. Disposable
// bootstrap identities are deterministic non-versioned values; production
// registrations may use versioned UUIDs. Validate the canonical shape here and
// let membership lookup decide whether the identifier exists.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ConfiguredTokenScopes {
  spaces: Array<{
    spaceId: string;
    pathPrefix: string | null;
    permissions: string[];
  }>;
}

export interface ConfiguredTokenProvisioning {
  tokenHash: string;
  scopes: ConfiguredTokenScopes;
}

function canonicalPathPrefix(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string") {
    throw new Error(
      "Each token scope pathPrefix must be null or a relative path.",
    );
  }
  const normalized = value.replaceAll("\\", "/").replace(/\/+$/, "");
  if (
    !normalized ||
    normalized.startsWith("/") ||
    normalized
      .split("/")
      .some((segment) => !segment || segment === "." || segment === "..")
  ) {
    throw new Error(
      "Token scope pathPrefix must be a non-empty relative path without dot segments.",
    );
  }
  return normalized;
}

export function validateConfiguredTokenScopes(
  value: unknown,
): ConfiguredTokenScopes {
  if (
    !value ||
    typeof value !== "object" ||
    !Array.isArray((value as { spaces?: unknown }).spaces)
  ) {
    throw new Error(
      "AKP_API_TOKEN_SCOPES must be an object with a non-empty spaces array.",
    );
  }
  const spaces = (value as { spaces: unknown[] }).spaces.map((candidate) => {
    if (!candidate || typeof candidate !== "object") {
      throw new Error("Each token scope must be an object.");
    }
    const scope = candidate as Record<string, unknown>;
    if (typeof scope.spaceId !== "string" || !UUID.test(scope.spaceId)) {
      throw new Error("Each token scope requires a valid UUID spaceId.");
    }
    if (!("pathPrefix" in scope)) {
      throw new Error(
        "Each token scope must declare pathPrefix explicitly (null for whole-space).",
      );
    }
    if (
      !Array.isArray(scope.permissions) ||
      !scope.permissions.length ||
      !scope.permissions.every(
        (item) => typeof item === "string" && PERMISSIONS.has(item),
      )
    ) {
      throw new Error(
        "Each token scope requires one or more supported permissions.",
      );
    }
    return {
      spaceId: scope.spaceId,
      pathPrefix: canonicalPathPrefix(scope.pathPrefix),
      permissions: [...new Set(scope.permissions as string[])].sort(),
    };
  });
  if (!spaces.length)
    throw new Error("AKP_API_TOKEN_SCOPES.spaces cannot be empty.");
  return { spaces };
}

/**
 * Validates the configured bootstrap token and its explicit least-privilege
 * scopes from the environment. Only the SHA-256 of the token leaves here.
 */
export function configuredTokenProvisioning(
  environment: Record<string, string | undefined>,
): ConfiguredTokenProvisioning {
  const token = environment.AKP_API_TOKEN;
  const scopeJson = environment.AKP_API_TOKEN_SCOPES;
  if (!token || token.length < 24 || token === "dev-admin-token") {
    throw new Error(
      "AKP_API_TOKEN must be a non-default secret of at least 24 characters.",
    );
  }
  if (!scopeJson) {
    throw new Error(
      "AKP_API_TOKEN_SCOPES is required. Persist explicit least-privilege token scopes rather than inheriting all memberships.",
    );
  }
  let scopes: unknown;
  try {
    scopes = JSON.parse(scopeJson);
  } catch {
    throw new Error("AKP_API_TOKEN_SCOPES must be valid JSON.");
  }
  return {
    tokenHash: createHash("sha256").update(token).digest("hex"),
    scopes: validateConfiguredTokenScopes(scopes),
  };
}
