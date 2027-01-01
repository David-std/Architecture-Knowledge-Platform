import { isFromInside } from "./forwarded-credentials.js";
import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  spaceGovernancePolicyDecisions,
  withImpliedPermissions,
  type Postgres,
} from "@akp/postgres";
import {
  PERSON_TOKEN_GOVERNANCE_DENIED,
  governanceRouteAction,
  mayRunGovernanceActions,
  personTokenGovernanceAllowed,
  personTokenGovernanceDetail,
} from "@akp/contracts";
import {
  AGENT_WRITE_CREDENTIAL_BLOCKED,
  findCredentials,
  isWriteAction,
} from "./agent-write-policy.js";

export type Permission =
  | "knowledge:read"
  | "source:read"
  | "source:write"
  | "knowledge:propose"
  | "knowledge:curate"
  | "knowledge:review"
  | "eval:run"
  | "admin";

export interface Actor {
  id: string;
  email: string;
  roles: string[];
  spaceIds: string[];
  memberships: Array<{
    spaceId: string;
    role: string;
    pathPrefix: string | null;
    permissions?: Permission[];
  }>;
  authenticationKind: "API_TOKEN" | "WEB_SESSION" | "PRINCIPAL_TOKEN";
  principalId: string;
  principalKind:
    | "HUMAN"
    | "AGENT_PROCESS"
    | "SERVICE_ACCOUNT"
    | "CONNECTOR"
    | "MAINTENANCE_JOB";
  parentPrincipalId: string | null;
  principalSessionId: string | null;
  principalVaultId: string | null;
  principalAllowedActions: string[];
  principalPolicyRevision: number;
  /**
   * Stable only for the currently authenticated credential and its effective
   * authorization tuples. It is intentionally a hash rather than a raw token
   * or session value so it can safely partition idempotency records.
   */
  idempotencyScopeFingerprint: string;
  sessionId?: string;
}

interface PersistedTokenScope {
  spaceId: string;
  pathPrefix: string | null;
  permissions: Permission[];
}

interface AuthenticationRow {
  credential_hash: string;
  csrf_hash: string | null;
  session_id: string | null;
  authentication_kind: string;
  token_id: string | null;
  token_scopes: unknown;
  principal_id: string | null;
  credential_policy_revision: number | null;
  credential_allowed_actions: string[] | null;
  id: string;
  email: string;
  roles: string[];
  space_ids: string[];
  memberships: Array<Record<string, unknown>>;
}

const ROLE_PERMISSIONS: Record<string, Permission[]> = {
  VIEWER: ["knowledge:read", "source:read"],
  CONTRIBUTOR: [
    "knowledge:read",
    "source:read",
    "source:write",
    "knowledge:propose",
  ],
  CURATOR: [
    "knowledge:read",
    "source:read",
    "source:write",
    "knowledge:propose",
    "knowledge:curate",
  ],
  REVIEWER: [
    "knowledge:read",
    "source:read",
    "knowledge:curate",
    "knowledge:review",
  ],
  ARCHITECT: [
    "knowledge:read",
    "source:read",
    "source:write",
    "knowledge:propose",
    "knowledge:curate",
    "knowledge:review",
    "eval:run",
  ],
  ADMIN: [
    "knowledge:read",
    "source:read",
    "source:write",
    "knowledge:propose",
    "knowledge:curate",
    "knowledge:review",
    "eval:run",
    "admin",
  ],
  SERVICE_ACCOUNT: ["knowledge:read", "source:read", "source:write"],
};

function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function normalizePath(
  value: string | null | undefined,
): string | null | undefined {
  if (value === null || value === undefined) return null;
  const candidate = value.replaceAll("\\", "/");
  if (
    candidate.startsWith("/") ||
    /^[A-Za-z]:/.test(candidate) ||
    candidate.includes("\u0000")
  ) {
    return undefined;
  }
  const normalized = candidate.replace(/\/+$/, "");
  if (
    !normalized ||
    normalized.includes("//") ||
    normalized
      .split("/")
      .some(
        (segment) =>
          !segment ||
          segment === "." ||
          segment === ".." ||
          segment.includes(":") ||
          /[\u0000-\u001f]/.test(segment),
      )
  ) {
    return undefined;
  }
  return normalized;
}

function intersectPathPrefixes(
  left: string | null | undefined,
  right: string | null | undefined,
): string | null | undefined {
  if (left === undefined || right === undefined) return undefined;
  if (!left) return right;
  if (!right) return left;
  if (left === right || left.startsWith(`${right}/`)) return left;
  if (right.startsWith(`${left}/`)) return right;
  return undefined;
}

function permissionsForMembership(membership: Actor["memberships"][number]) {
  return withImpliedPermissions(
    membership.permissions ?? ROLE_PERMISSIONS[membership.role] ?? [],
  );
}

function isPermission(value: unknown): value is Permission {
  return (
    typeof value === "string" &&
    [
      "knowledge:read",
      "source:read",
      "source:write",
      "knowledge:propose",
      "knowledge:curate",
      "knowledge:review",
      "eval:run",
      "admin",
    ].includes(value)
  );
}

function parseTokenScopes(value: unknown): PersistedTokenScope[] {
  if (!value || typeof value !== "object") return [];
  const spaces = (value as { spaces?: unknown }).spaces;
  if (!Array.isArray(spaces)) return [];
  return spaces.flatMap((candidate) => {
    if (!candidate || typeof candidate !== "object") return [];
    const scope = candidate as Record<string, unknown>;
    if (typeof scope.spaceId !== "string") return [];
    const permissions = Array.isArray(scope.permissions)
      ? withImpliedPermissions(scope.permissions.filter(isPermission))
      : [];
    if (!permissions.length) return [];
    const pathPrefix =
      scope.pathPrefix === null
        ? null
        : typeof scope.pathPrefix === "string"
          ? normalizePath(scope.pathPrefix)
          : undefined;
    if (pathPrefix === undefined) return [];
    return [
      {
        spaceId: scope.spaceId,
        pathPrefix,
        permissions,
      },
    ];
  });
}

function scopeMemberships(
  memberships: Actor["memberships"],
  tokenScopes: unknown,
): Actor["memberships"] {
  const scopes = parseTokenScopes(tokenScopes);
  return memberships.flatMap((membership) => {
    const membershipPermissions = permissionsForMembership(membership);
    const membershipPrefix = normalizePath(membership.pathPrefix);
    if (membershipPrefix === undefined) return [];
    return scopes.flatMap((scope) => {
      if (scope.spaceId !== membership.spaceId) return [];
      const pathPrefix = intersectPathPrefixes(
        membershipPrefix,
        scope.pathPrefix,
      );
      if (pathPrefix === undefined) return [];
      const permissions = membershipPermissions.filter((permission) =>
        scope.permissions.includes(permission),
      );
      if (!permissions.length) return [];
      return [
        {
          spaceId: membership.spaceId,
          role: membership.role,
          pathPrefix,
          permissions,
        },
      ];
    });
  });
}

/** Persist only authorization already effective for the current actor. A web
 * session is a bearer credential in its own right, so it must carry this
 * least-privilege snapshot instead of expanding back to every user membership.
 */
export function serializeEffectiveScopes(actor: Pick<Actor, "memberships">): {
  spaces: PersistedTokenScope[];
} {
  const seen = new Set<string>();
  const spaces = actor.memberships
    .map((membership) => ({
      spaceId: membership.spaceId,
      pathPrefix: normalizePath(membership.pathPrefix),
      permissions: [...permissionsForMembership(membership)].sort(),
    }))
    .filter(
      (scope): scope is PersistedTokenScope =>
        scope.permissions.length > 0 && scope.pathPrefix !== undefined,
    )
    .sort((left, right) =>
      `${left.spaceId}:${left.pathPrefix ?? ""}:${left.permissions.join(",")}`.localeCompare(
        `${right.spaceId}:${right.pathPrefix ?? ""}:${right.permissions.join(",")}`,
      ),
    )
    .filter((scope) => {
      const key = `${scope.spaceId}:${scope.pathPrefix ?? ""}:${scope.permissions.join(",")}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  return { spaces };
}

export function authorizationPolicyFingerprint(actor: Actor): string {
  const canonicalMemberships = actor.memberships
    .map((membership) => ({
      spaceId: membership.spaceId,
      pathPrefix: normalizePath(membership.pathPrefix),
      permissions: [...permissionsForMembership(membership)].sort(),
    }))
    .sort((left, right) =>
      JSON.stringify(left).localeCompare(JSON.stringify(right)),
    );
  return createHash("sha256")
    .update(
      JSON.stringify({
        memberships: canonicalMemberships,
        principal: {
          id: actor.principalId,
          kind: actor.principalKind,
          parentPrincipalId: actor.parentPrincipalId,
          sessionId: actor.principalSessionId,
          vaultId: actor.principalVaultId,
          allowedActions: [...actor.principalAllowedActions].sort(),
          policyRevision: actor.principalPolicyRevision,
        },
      }),
    )
    .digest("hex");
}

function idempotencyScopeFingerprint(
  authenticationKind: Actor["authenticationKind"],
  credentialId: string,
  memberships: Actor["memberships"],
  tokenScopes: unknown,
  vaultAuthorizationState: readonly Record<string, unknown>[],
  principal: {
    id: string;
    kind: string;
    vaultId: string | null;
    policyRevision: number;
    allowedActions: string[];
  },
): string {
  const canonicalMemberships = memberships
    .map((membership) => ({
      spaceId: membership.spaceId,
      pathPrefix: normalizePath(membership.pathPrefix),
      permissions: [...permissionsForMembership(membership)].sort(),
    }))
    .sort((left, right) =>
      JSON.stringify(left).localeCompare(JSON.stringify(right)),
    );
  return createHash("sha256")
    .update(
      JSON.stringify({
        authenticationKind,
        credentialId,
        memberships: canonicalMemberships,
        // A vault grant is an independent authorization boundary. Include the
        // complete current grant set (including disabled rows) and the
        // credential's persisted token/session scope so an idempotency replay
        // cannot survive a vault revocation or scope narrowing.
        tokenScopes,
        principal: {
          ...principal,
          allowedActions: [...principal.allowedActions].sort(),
        },
        vaultAuthorizationState: vaultAuthorizationState
          .map((membership) => ({
            vaultId: String(membership.vault_id ?? ""),
            spaceId: String(membership.space_id ?? ""),
            visibility: String(membership.vault_visibility ?? ""),
            vaultEnabled: membership.vault_enabled !== false,
            role:
              membership.role === null || membership.role === undefined
                ? null
                : String(membership.role),
            pathPrefix:
              membership.path_prefix === null ||
              membership.path_prefix === undefined
                ? null
                : String(membership.path_prefix),
            permissions: Array.isArray(membership.permissions)
              ? membership.permissions
                  .filter(
                    (permission): permission is string =>
                      typeof permission === "string",
                  )
                  .sort()
              : (membership.permissions ?? []),
            membershipEnabled:
              membership.membership_enabled === null ||
              membership.membership_enabled === undefined
                ? null
                : membership.membership_enabled !== false,
          }))
          .sort((left, right) =>
            JSON.stringify(left).localeCompare(JSON.stringify(right)),
          ),
      }),
    )
    .digest("hex");
}

function safeHashEquals(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, "hex");
  const rightBuffer = Buffer.from(right, "hex");
  return (
    leftBuffer.length === rightBuffer.length &&
    timingSafeEqual(leftBuffer, rightBuffer)
  );
}

function cookieValue(header: string | undefined, name: string): string {
  if (!header) return "";
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    const value = part.slice(separator + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return "";
    }
  }
  return "";
}

export function actorOf(request: FastifyRequest): Actor | null {
  return (request as FastifyRequest & { actor?: Actor }).actor ?? null;
}

export function hasPermission(
  actor: Actor,
  permission: Permission,
  spaceId?: string,
): boolean {
  return actor.memberships.some(
    (membership) =>
      (!spaceId || membership.spaceId === spaceId) &&
      permissionsForMembership(membership).includes(permission),
  );
}

export function hasSpaceAccess(
  actor: Actor | null,
  spaceId: string,
  permission: Permission,
): boolean {
  return Boolean(actor && hasPermission(actor, permission, spaceId));
}

export function spaceIdsForPermission(
  actor: Actor | null,
  permission: Permission,
): string[] {
  if (!actor) return [];
  return [
    ...new Set(
      actor.memberships
        .filter((membership) =>
          permissionsForMembership(membership).includes(permission),
        )
        .map((membership) => membership.spaceId),
    ),
  ];
}

export function rolesForPermission(
  actor: Actor | null,
  spaceId: string,
  permission: Permission,
): string[] {
  if (!actor) return [];
  return [
    ...new Set(
      actor.memberships
        .filter(
          (membership) =>
            membership.spaceId === spaceId &&
            permissionsForMembership(membership).includes(permission),
        )
        .map((membership) => membership.role),
    ),
  ].sort();
}

export function hasPathAccess(
  actor: Actor | null,
  spaceId: string,
  permission: Permission,
  relativePath: string,
): boolean {
  if (!actor) return false;
  const normalized = normalizePath(relativePath);
  if (normalized === undefined || normalized === null) return false;
  return actor.memberships.some((membership) => {
    if (
      membership.spaceId !== spaceId ||
      !permissionsForMembership(membership).includes(permission)
    ) {
      return false;
    }
    const prefix = normalizePath(membership.pathPrefix);
    if (prefix === undefined) return false;
    return (
      !prefix || normalized === prefix || normalized.startsWith(`${prefix}/`)
    );
  });
}

/**
 * Return the normalized path scopes that currently grant a permission in one
 * space. Callers that execute recursive SQL use these values before ranking or
 * traversal so an unauthorized document cannot act as an invisible bridge.
 */
export function pathPrefixesForPermission(
  actor: Actor | null,
  spaceId: string,
  permission: Permission,
): Array<string | null> {
  if (!actor) return [];
  const prefixes = actor.memberships.flatMap((membership) => {
    if (
      membership.spaceId !== spaceId ||
      !permissionsForMembership(membership).includes(permission)
    ) {
      return [];
    }
    const prefix = normalizePath(membership.pathPrefix);
    return prefix === undefined ? [] : [prefix];
  });
  return [
    ...new Map(prefixes.map((prefix) => [prefix ?? "", prefix])).values(),
  ];
}

/** A path-scoped membership cannot read or mutate a resource that has no
 * canonical knowledge path to evaluate. This conservative default avoids
 * leaking raw sources, jobs or workspace-wide operational metadata. */
export function hasUnrestrictedPathAccess(
  actor: Actor | null,
  spaceId: string,
  permission: Permission,
): boolean {
  return Boolean(
    actor?.memberships.some(
      (membership) =>
        membership.spaceId === spaceId &&
        normalizePath(membership.pathPrefix) === null &&
        permissionsForMembership(membership).includes(permission),
    ),
  );
}

/** Pathless operational resources (jobs, index metadata, error registers,
 * schema reports) cannot be safely filtered by a document prefix. Callers of
 * those routes must have an unrestricted membership for the relevant space. */
export function unrestrictedSpaceIdsForPermission(
  actor: Actor | null,
  permission: Permission,
): string[] {
  return spaceIdsForPermission(actor, permission).filter((spaceId) =>
    hasUnrestrictedPathAccess(actor, spaceId, permission),
  );
}

export function hasPrincipalAction(
  actor: Actor | null,
  action: string,
): boolean {
  return Boolean(
    actor &&
    (actor.principalAllowedActions.includes("*") ||
      actor.principalAllowedActions.includes(action)),
  );
}

export function requirePrincipalAction(
  action: string,
): (request: FastifyRequest, reply: FastifyReply) => Promise<void> {
  return async (request, reply) => {
    const actor = actorOf(request);
    if (!actor) {
      await reply.code(401).send({ code: "AUTHENTICATION_REQUIRED" });
      return;
    }
    if (!hasPrincipalAction(actor, action)) {
      await reply.code(403).send({ code: "PRINCIPAL_ACTION_DENIED", action });
    }
  };
}

export function requirePermission(
  permission: Permission,
): (request: FastifyRequest, reply: FastifyReply) => Promise<void> {
  return async (request, reply) => {
    const actor = actorOf(request);
    if (!actor) {
      await reply.code(401).send({ code: "AUTHENTICATION_REQUIRED" });
      return;
    }
    if (!hasPermission(actor, permission)) {
      await reply.code(403).send({ code: "PERMISSION_DENIED", permission });
    }
  };
}

/** What of an uploaded file is text, so that it is screened like the rest. */
function screenableBody(body: unknown): unknown {
  if (!Buffer.isBuffer(body)) return body;
  const head = body.subarray(0, 1024 * 1024);
  return head.includes(0) ? null : head.toString("utf8");
}

/**
 * The path of a request for the rules on routes: the one of the route that
 * answers it. The router also accepts a path written another way, with
 * letters encoded or a whole address, and the text would get past a rule.
 */
export function routePath(request: FastifyRequest): string {
  return request.routeOptions?.url ?? request.url.split("?")[0] ?? "";
}

export function agentProcessRouteAction(
  method: string,
  requestPath: string,
): string | null {
  if (requestPath === "/v1/auth/session" && method === "GET") {
    return "workspace:read";
  }
  if (requestPath === "/v1/sessions" && method === "GET") {
    return "workspace:read";
  }
  if (requestPath === "/v1/workspace/handoffs/inbox" && method === "GET") {
    return "workspace:read";
  }
  if (/^\/v1\/sessions\/[^/]+\/state$/.test(requestPath) && method === "GET") {
    return "workspace:read";
  }
  if (
    /^\/v1\/sessions\/[^/]+\/bootstrap$/.test(requestPath) &&
    method === "POST"
  ) {
    return "workspace:read";
  }
  // An agent whose session fell behind takes it to the present knowledge.
  if (
    /^\/v1\/sessions\/[^/]+\/refresh$/.test(requestPath) &&
    method === "POST"
  ) {
    return "workspace:event:append";
  }
  // An agent reads the ticket and work references linked to its own session;
  // recording them stays with people.
  if (
    /^\/v1\/sessions\/[^/]+\/external-refs$/.test(requestPath) &&
    method === "GET"
  ) {
    return "workspace:read";
  }
  // Reading one document by id; the route applies the agent's vault and its
  // trust and screening floor, as retrieval does.
  if (/^\/v1\/documents\/[^/]+$/.test(requestPath) && method === "GET") {
    return "knowledge:read";
  }
  // What a search hit leads to: the passage around it, its evidence, the page
  // of the original, what depends on it. Each route keeps the agent's vault
  // and leaves out what is under its floor. Stored context packets are not
  // here: an agent does not redeem what may have been built for somebody else.
  if (
    method === "GET" &&
    (/^\/v1\/documents\/[^/]+\/(?:evidence|units\/[^/]+\/window)$/.test(
      requestPath,
    ) ||
      /^\/v1\/sources\/[^/]+\/pages\/[^/]+\/image$/.test(requestPath) ||
      /^\/v1\/(?:impact|context-packs)\/[^/]+$/.test(requestPath) ||
      /^\/v1\/vaults\/[^/]+\/(?:themes|entity-graph\/nodes(?:\/[^/]+)?)$/.test(
        requestPath,
      ))
  ) {
    return "knowledge:read";
  }
  // What the agent itself asked, for when it was cut before the answer.
  if (/^\/v1\/questions(?:\/[^/]+)?$/.test(requestPath)) {
    return "knowledge:read";
  }
  // The history of its project: an agent reads it, writes in it and takes a
  // decision of it to review. Sharing a conversation and forgetting anything
  // stay with people.
  if (
    /^\/v1\/history(?:-conversations|-export|-news)?(?:\/|$)/.test(requestPath)
  ) {
    if (method === "GET") return "knowledge:read";
    if (requestPath === "/v1/history-news/seen")
      return method === "POST" ? "knowledge:read" : null;
    if (/^\/v1\/history\/[^/]+\/proposals$/.test(requestPath))
      return method === "POST" ? "knowledge:propose" : null;
    if (method === "POST") return "workspace:event:append";
    return method === "PATCH" && /^\/v1\/history\/[^/]+$/.test(requestPath)
      ? "workspace:event:append"
      : null;
  }
  // The map of a repository: made and sent from the agent's own machine.
  if (requestPath === "/v1/projects/maps" && method === "POST") {
    return "source:add";
  }
  if (
    // Which commit the repository is at is said by whoever reads its map.
    /^\/v1\/projects\/[^/]+\/map\/state$/.test(requestPath) &&
    method === "POST"
  ) {
    return "knowledge:read";
  }
  if (
    /^\/v1\/projects\/(?:maps|[^/]+\/map(?:\/[a-z]+)?)$/.test(requestPath) &&
    method === "GET"
  ) {
    return "knowledge:read";
  }
  // Its own vault, so that an agent knows the ids it has to pass.
  if (requestPath === "/v1/vaults" && method === "GET") {
    return "workspace:read";
  }
  // The list of its own base; the route leaves the others out.
  if (
    /^\/v1\/vaults\/[^/]+\/documents$/.test(requestPath) &&
    method === "GET"
  ) {
    return "knowledge:read";
  }
  if (
    /^\/v1\/sessions\/[^/]+\/promotions$/.test(requestPath) &&
    method === "POST"
  ) {
    return "knowledge:propose";
  }
  if (
    /^\/v1\/sessions\/[^/]+\/claims$/.test(requestPath) &&
    method === "POST"
  ) {
    return "workspace:claim";
  }
  if (
    /^\/v1\/sessions\/[^/]+\/claims\/heartbeat$/.test(requestPath) &&
    method === "POST"
  ) {
    return "workspace:claim";
  }
  if (
    /^\/v1\/sessions\/[^/]+\/claims\/release$/.test(requestPath) &&
    method === "POST"
  ) {
    return "workspace:claim";
  }
  if (
    /^\/v1\/sessions\/[^/]+\/claims\/handoff$/.test(requestPath) &&
    method === "POST"
  ) {
    return "workspace:handoff";
  }
  if (
    /^\/v1\/sessions\/[^/]+\/handoffs\/[^/]+\/import$/.test(requestPath) &&
    method === "POST"
  ) {
    return "workspace:handoff";
  }
  if (
    /^\/v1\/sessions\/[^/]+\/events$/.test(requestPath) &&
    method === "POST"
  ) {
    return "workspace:event:append";
  }
  if (
    /^\/v1\/sessions\/[^/]+\/decisions(?:\/[^/]+)?$/.test(requestPath) &&
    method === "GET"
  ) {
    return "workspace:read";
  }
  if (
    /^\/v1\/sessions\/[^/]+\/decisions$/.test(requestPath) &&
    method === "POST"
  ) {
    return "workspace:event:append";
  }
  if (
    /^\/v1\/sessions\/[^/]+\/decisions\/[^/]+\/(?:alternatives|objections|consultations|selection)$/.test(
      requestPath,
    ) &&
    method === "POST"
  ) {
    return "workspace:event:append";
  }
  if (
    /^\/v1\/sessions\/[^/]+\/decisions\/[^/]+\/(?:alternatives\/[^/]+\/decision|objections\/[^/]+\/resolve|consultations\/[^/]+\/respond)$/.test(
      requestPath,
    ) &&
    method === "POST"
  ) {
    return "workspace:event:append";
  }
  if (
    /^\/v1\/sessions\/[^/]+\/decisions\/[^/]+\/capture$/.test(requestPath) &&
    method === "POST"
  ) {
    return "knowledge:propose";
  }
  if (
    [
      "/v1/search",
      "/v1/search/suggestions",
      "/v1/context",
      "/v1/answer",
    ].includes(requestPath) &&
    method === "POST"
  ) {
    return "knowledge:read";
  }
  if (
    /^\/v1\/vaults\/[^/]+\/retrieval-settings$/.test(requestPath) &&
    method === "GET"
  ) {
    return "knowledge:read";
  }
  if (
    /^\/v1\/spaces\/[^/]+\/model-roles$/.test(requestPath) &&
    method === "GET"
  ) {
    return "knowledge:read";
  }
  if (
    /^\/v1\/vaults\/[^/]+\/screening$/.test(requestPath) &&
    method === "GET"
  ) {
    return "knowledge:read";
  }
  if (
    /^\/v1\/sources\/[^/]+\/classification$/.test(requestPath) &&
    method === "GET"
  ) {
    return "knowledge:read";
  }
  // A file from the agent's own machine. A path on the server stays with
  // people: it would let an agent read what the server can.
  if (
    (requestPath === "/v1/ingest/upload" && method === "POST") ||
    (/^\/v1\/sources\/[^/]+\/read-again$/.test(requestPath) &&
      method === "POST") ||
    (/^\/v1\/ingest(?:\/[^/]+)?$/.test(requestPath) && method === "GET")
  ) {
    return "source:add";
  }
  // Model work the space gave to assistants; people see what waits.
  if (
    (/^\/v1\/model-tasks(?:\/[^/]+\/image)?$/.test(requestPath) &&
      method === "GET") ||
    (/^\/v1\/model-tasks\/(?:next|[^/]+\/answer)$/.test(requestPath) &&
      method === "POST")
  ) {
    return "model:serve";
  }
  if (requestPath === "/v1/proposals" && method === "POST") {
    return "knowledge:propose";
  }
  // What it proposed itself, to correct it; the routes look at whose it is.
  if (
    (/^\/v1\/reviews\/[^/]+(?:\/files)?$/.test(requestPath) &&
      method === "GET") ||
    (/^\/v1\/reviews\/[^/]+\/(?:revise|submit)$/.test(requestPath) &&
      method === "POST")
  ) {
    return "knowledge:propose";
  }
  // Issued only on request; the team policy (REVIEW_DECISION) still decides
  // whether the agent may decide, and the review must be in its vault.
  if (
    (requestPath === "/v1/reviews" && method === "GET") ||
    (/^\/v1\/reviews\/[^/]+\/decision$/.test(requestPath) && method === "POST")
  ) {
    return "knowledge:review";
  }
  if (
    /^\/v1\/sessions\/[^/]+\/ticket-actions$/.test(requestPath) &&
    method === "POST"
  ) {
    return "tickets:write";
  }
  return null;
}

/**
 * Whether the team policy lets this person's API token run governance
 * actions: every space the token reaches must allow
 * PERSON_TOKEN_GOVERNANCE. Any other credential: false (it does not apply).
 */
export async function personTokenGovernanceAllowedFor(
  db: Postgres,
  actor: Pick<Actor, "principalKind" | "authenticationKind" | "spaceIds">,
): Promise<boolean> {
  if (
    actor.principalKind !== "HUMAN" ||
    actor.authenticationKind !== "API_TOKEN"
  )
    return false;
  const decisions = await spaceGovernancePolicyDecisions(db.pool, {
    spaceIds: actor.spaceIds,
    action: "PERSON_TOKEN_GOVERNANCE",
  });
  return personTokenGovernanceAllowed(decisions, actor.spaceIds);
}

/**
 * Routes that create a Web session by interactive sign-in, or refuse the
 * removed token exchange. They are reachable without a credential.
 */
const PUBLIC_SIGN_IN_ROUTES = new Set([
  "GET /v1/auth/methods",
  "POST /v1/auth/sign-in/password",
  "POST /v1/auth/oidc/start",
  "POST /v1/auth/oidc/callback",
  "POST /v1/auth/session",
  // Whoever makes an account on their own, where the operator allows it.
  "POST /v1/auth/sign-up",
  // The holder of an invitation has no account yet.
  // Nor has a way in whoever forgot their password.
  "POST /v1/auth/password-link/preview",
  "POST /v1/auth/password-link",
  "POST /v1/invitations/preview",
  "POST /v1/invitations/accept",
  // A program that signs in shows a code and has no credential yet; with a
  // connection it asks for a credential of one base. They check their own.
  "POST /v1/connections/device",
  "POST /v1/connections/device/token",
  "POST /v1/connections/token",
  "POST /v1/connections/oauth/clients",
  "POST /v1/connections/oauth/authorizations",
  "POST /v1/connections/oauth/token",
  "GET /v1/connections/self",
  "GET /v1/connections/self/sessions",
  "DELETE /v1/connections/self",
]);

export function isPublicSignInRoute(method: string, path: string): boolean {
  return PUBLIC_SIGN_IN_ROUTES.has(`${method.toUpperCase()} ${path}`);
}

/** The session scope of a person who just signed in: their memberships. */
export async function membershipScopesForUser(
  db: Postgres,
  userId: string,
): Promise<{ spaces: PersistedTokenScope[] }> {
  const result = await db.pool.query<{
    space_id: string;
    role: string;
    path_prefix: string | null;
  }>(
    "select space_id::text,role,path_prefix from memberships where user_id=$1",
    [userId],
  );
  return serializeEffectiveScopes({
    memberships: result.rows.map((row) => ({
      spaceId: row.space_id,
      role: row.role,
      pathPrefix: row.path_prefix,
    })),
  });
}

export function registerAuthentication(
  app: FastifyInstance,
  db: Postgres,
): void {
  app.addHook("preHandler", async (request, reply) => {
    const requestPath = routePath(request);
    if (!requestPath.startsWith("/v1/")) return;
    // Interactive sign-in routes run before a person has a credential; they
    // authenticate the person themselves and ignore any bearer token.
    if (isPublicSignInRoute(request.method, requestPath)) return;
    const authorization = request.headers.authorization;
    const bearer = authorization?.startsWith("Bearer ")
      ? authorization.slice(7).trim()
      : "";
    const sessionToken = cookieValue(request.headers.cookie, "akp_session");
    const token = bearer || sessionToken;
    if (!token) {
      await reply.code(401).send({ code: "AUTHENTICATION_REQUIRED" });
      return;
    }
    const hash = tokenHash(token);
    const result = await db.pool.query<AuthenticationRow>(
      `
      with credential as (
        select id token_id,user_id,token_hash credential_hash,null::text csrf_hash,
               null::uuid session_id,'API_TOKEN'::text authentication_kind,scopes token_scopes,
               null::uuid principal_id,null::bigint credential_policy_revision,
               array['*']::text[] credential_allowed_actions
          from api_tokens
         where revoked_at is null
           and (expires_at is null or expires_at > now())
           and token_hash=$1
        union all
        select null::uuid token_id,user_id,token_hash,csrf_hash,id,'WEB_SESSION'::text,
               scopes token_scopes,null::uuid,null::bigint,array['*']::text[]
          from web_sessions
         where revoked_at is null and expires_at > now() and token_hash=$1
           and last_seen_at > now() - make_interval(mins => idle_timeout_minutes)
        union all
        select id token_id,user_id,token_hash,null::text,null::uuid,
               'PRINCIPAL_TOKEN'::text,scopes,principal_id,policy_revision,allowed_actions
          from principal_credentials
         where revoked_at is null and expires_at > now() and token_hash=$1
      )
      select c.credential_hash,c.csrf_hash,c.session_id,c.authentication_kind,c.token_id,c.token_scopes,
             c.principal_id,c.credential_policy_revision,c.credential_allowed_actions,
             u.id, u.email,
             array_remove(array_agg(distinct m.role), null) roles,
             array_remove(array_agg(distinct m.space_id::text), null) space_ids,
             coalesce(
               jsonb_agg(
                 distinct jsonb_build_object(
                   'spaceId',m.space_id::text,'role',m.role,'pathPrefix',m.path_prefix
                 )
               ) filter (where m.id is not null),
               '[]'::jsonb
             ) memberships
        from credential c
        join users u on u.id = c.user_id
        left join memberships m on m.user_id = u.id
       group by c.credential_hash,c.csrf_hash,c.session_id,c.authentication_kind,c.token_id,c.token_scopes,
                c.principal_id,c.credential_policy_revision,c.credential_allowed_actions,u.id,u.email
       limit 1
      `,
      [hash],
    );
    const row = result.rows[0];
    if (!row || !safeHashEquals(hash, String(row.credential_hash))) {
      await reply.code(401).send({ code: "INVALID_TOKEN" });
      return;
    }
    const authenticationKind = String(
      row.authentication_kind,
    ) as Actor["authenticationKind"];
    if (
      authenticationKind === "WEB_SESSION" &&
      !["GET", "HEAD", "OPTIONS"].includes(request.method) &&
      // A search of the server for a page that only reads: whoever asked for
      // the page is who is signed in, and a search changes nothing.
      !(isFromInside(request) && routePath(request) === "/v1/search")
    ) {
      const csrfHeader = request.headers["x-csrf-token"];
      const csrf = Array.isArray(csrfHeader) ? csrfHeader[0] : csrfHeader;
      const csrfHash = csrf ? tokenHash(csrf) : "";
      if (!csrfHash || !safeHashEquals(csrfHash, String(row.csrf_hash))) {
        await reply.code(403).send({ code: "CSRF_TOKEN_REQUIRED" });
        return;
      }
    }
    const principalResult = await db.pool.query<Record<string, unknown>>(
      `select p.id,p.kind,p.parent_principal_id,p.session_id,p.vault_id,p.allowed_actions,
              p.policy_revision,p.state,parent.state parent_state
         from principals p
         left join principals parent on parent.id=p.parent_principal_id
        where p.id=coalesce(
          $1::uuid,
          (select id from principals where kind='HUMAN' and user_id=$2 limit 1)
        )
        limit 1`,
      [row.principal_id, row.id],
    );
    const principal = principalResult.rows[0];
    // Derived principals never outlive their authority root. Checking only the
    // child state would let an issued AGENT_PROCESS continue after its parent
    // human principal was revoked. Fail closed as an invalid credential when
    // the recorded parent is missing or no longer active.
    if (
      !principal ||
      principal.state !== "ACTIVE" ||
      (principal.parent_principal_id && principal.parent_state !== "ACTIVE")
    ) {
      await reply.code(401).send({ code: "INVALID_TOKEN" });
      return;
    }
    if (
      String(row.authentication_kind) === "PRINCIPAL_TOKEN" &&
      Number(row.credential_policy_revision) !==
        Number(principal.policy_revision)
    ) {
      await reply.code(401).send({ code: "PRINCIPAL_POLICY_CHANGED" });
      return;
    }
    const principalActions = Array.isArray(principal.allowed_actions)
      ? principal.allowed_actions.map(String)
      : [];
    const credentialActions = Array.isArray(row.credential_allowed_actions)
      ? row.credential_allowed_actions.map(String)
      : [];
    const principalAllowedActions = principalActions.includes("*")
      ? credentialActions
      : credentialActions.filter((action) => principalActions.includes(action));

    const databaseMemberships = (row.memberships ?? []).flatMap(
      (membership: Record<string, unknown>) => {
        const pathPrefix =
          membership.pathPrefix === null || membership.pathPrefix === undefined
            ? null
            : normalizePath(String(membership.pathPrefix));
        if (pathPrefix === undefined) return [];
        return [
          {
            spaceId: String(membership.spaceId),
            role: String(membership.role),
            pathPrefix,
          },
        ];
      },
    );
    // An API token is a credential with persisted scopes, re-intersected with
    // the memberships of now on every request. A web session is the person:
    // what they may do is what it is now, so a role that somebody gave or took
    // away holds at once and nobody has to sign in again.
    const memberships = row.session_id
      ? databaseMemberships.flatMap((membership) => {
          const permissions = [...permissionsForMembership(membership)];
          return permissions.length ? [{ ...membership, permissions }] : [];
        })
      : scopeMemberships(databaseMemberships, row.token_scopes);
    // Include every vault in the actor's effective spaces, not only explicit
    // grants. TEAM/CENTRAL access can be inherited from a space membership,
    // and a disabled vault or TEAM -> PRIVATE transition must invalidate a
    // completed idempotency replay before route-specific authorization runs.
    const vaultAuthorizationState = await db.pool.query(
      `
      select v.id::text vault_id, v.space_id::text, v.visibility vault_visibility,
             v.enabled vault_enabled, vm.role, vm.path_prefix, vm.permissions,
             vm.enabled membership_enabled
        from vaults v
        left join vault_memberships vm
          on vm.vault_id=v.id and vm.user_id=$1
       where v.space_id=any($2::uuid[])
       order by v.id,vm.id
      `,
      [
        row.id,
        [...new Set(memberships.map((membership) => membership.spaceId))],
      ],
    );
    const credentialId = String(row.token_id ?? row.session_id ?? "unknown");
    const actor: Actor = {
      id: String(row.id),
      email: String(row.email),
      roles: [...new Set(memberships.map((membership) => membership.role))],
      spaceIds: [
        ...new Set(memberships.map((membership) => membership.spaceId)),
      ],
      memberships,
      authenticationKind,
      principalId: String(principal.id),
      principalKind: String(principal.kind) as Actor["principalKind"],
      parentPrincipalId: principal.parent_principal_id
        ? String(principal.parent_principal_id)
        : null,
      principalSessionId: principal.session_id
        ? String(principal.session_id)
        : null,
      principalVaultId: principal.vault_id ? String(principal.vault_id) : null,
      principalAllowedActions,
      principalPolicyRevision: Number(principal.policy_revision),
      idempotencyScopeFingerprint: idempotencyScopeFingerprint(
        authenticationKind,
        credentialId,
        memberships,
        row.token_scopes,
        vaultAuthorizationState.rows as Array<Record<string, unknown>>,
        {
          id: String(principal.id),
          kind: String(principal.kind),
          vaultId: principal.vault_id ? String(principal.vault_id) : null,
          policyRevision: Number(principal.policy_revision),
          allowedActions: principalAllowedActions,
        },
      ),
      ...(row.session_id ? { sessionId: String(row.session_id) } : {}),
    };
    (request as FastifyRequest & { actor: Actor }).actor = actor;
    if (actor.principalKind === "AGENT_PROCESS") {
      if (!actor.principalSessionId || !actor.principalVaultId) {
        await reply.code(401).send({ code: "PRINCIPAL_SCOPE_INVALID" });
        return;
      }
      const requiredAction = agentProcessRouteAction(
        request.method,
        requestPath,
      );
      const allowed =
        requiredAction &&
        (hasPrincipalAction(actor, requiredAction) ||
          // Whoever reviews reads each proposal too.
          (request.method === "GET" &&
            /^\/v1\/reviews\/[^/]+$/.test(requestPath) &&
            hasPrincipalAction(actor, "knowledge:review")));
      if (!allowed) {
        await reply.code(403).send({
          code: "PRINCIPAL_ROUTE_DENIED",
          ...(requiredAction ? { action: requiredAction } : {}),
        });
        return;
      }
      // A whole conversation is kept without those lines instead of refused.
      if (
        isWriteAction(requiredAction) &&
        !requestPath.startsWith("/v1/history-conversations")
      ) {
        const findings = findCredentials(screenableBody(request.body));
        if (findings.length) {
          await reply.code(422).send({
            code: AGENT_WRITE_CREDENTIAL_BLOCKED,
            action: requiredAction,
            findings,
            detail:
              "Agents may not write credentials. Refer to where the credential is kept instead of its value.",
          });
          return;
        }
      }
    }
    if (
      actor.principalKind === "MAINTENANCE_JOB" &&
      !["GET", "HEAD", "OPTIONS"].includes(request.method)
    ) {
      await reply.code(403).send({
        code: "MAINTENANCE_PRINCIPAL_MUTATION_DENIED",
      });
      return;
    }
    // Owner decision 2026-12-14: a person's API token (HTTP or CLI) does not
    // run a governance action; the shared rule is the one the MCP server
    // applies. A person runs these in a Web session, an agent with its own
    // principal (limited above by its route allowlist). Owner decision
    // 2026-12-20: a team may allow person tokens (PERSON_TOKEN_GOVERNANCE).
    const governanceAction = governanceRouteAction(request.method, requestPath);
    if (
      governanceAction &&
      !mayRunGovernanceActions({
        principalKind: actor.principalKind,
        authenticationKind: actor.authenticationKind,
        personTokenGovernanceAllowed: await personTokenGovernanceAllowedFor(
          db,
          actor,
        ),
      })
    ) {
      await reply.code(403).send({
        code: PERSON_TOKEN_GOVERNANCE_DENIED,
        action: governanceAction,
        detail: personTokenGovernanceDetail(
          `${request.method} ${request.url.split("?")[0] ?? request.url}`,
        ),
      });
      return;
    }
    if (actor.sessionId) {
      await db.pool.query(
        "update web_sessions set last_seen_at=now() where id=$1",
        [actor.sessionId],
      );
    }
  });
}

export async function audit(
  db: Postgres,
  request: FastifyRequest,
  action: string,
  resourceType: string,
  resourceId?: string,
  metadata: Record<string, unknown> = {},
  spaceId?: string,
): Promise<void> {
  await writeAuditEvent(
    db,
    request,
    actorOf(request),
    action,
    resourceType,
    resourceId,
    metadata,
    spaceId,
  );
}

/**
 * Audits an action of a person who has no request credential yet: a sign-in.
 * Skipped when the person has no space through which to attribute it; the
 * authentication trail still records the sign-in.
 */
export async function auditSignedInPerson(
  db: Postgres,
  request: FastifyRequest,
  person: { id: string; principalId: string | null; spaceIds: string[] },
  action: string,
  resourceType: string,
  resourceId: string,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  if (!person.spaceIds.length) return;
  await writeAuditEvent(
    db,
    request,
    person,
    action,
    resourceType,
    resourceId,
    metadata,
  );
}

/**
 * Audits an action on an organization itself, which has no space, or one of
 * a person who has just joined it and has no credential yet.
 */
export async function auditInOrganization(
  db: Postgres,
  request: FastifyRequest,
  organizationId: string,
  action: string,
  resourceType: string,
  resourceId: string,
  metadata: Record<string, unknown> = {},
  userId: string | null = actorOf(request)?.id ?? null,
): Promise<void> {
  await db.pool.query(
    `insert into audit_events(
       organization_id,space_id,actor_id,principal_id,action,resource_type,
       resource_id,metadata,trace_id
     ) values($1,null,$2,
              coalesce($3::uuid,(select id from principals
                                  where kind='HUMAN' and user_id=$2 limit 1)),
              $4,$5,$6,$7::jsonb,$8)`,
    [
      organizationId,
      userId,
      actorOf(request)?.principalId ?? null,
      action,
      resourceType,
      resourceId,
      JSON.stringify(sanitizeAuditMetadata(metadata)),
      request.id,
    ],
  );
}

/**
 * Audits what a person does with their own access, in every organization it
 * reaches: whoever runs one has to be able to see it.
 */
export async function auditInSpaces(
  db: Postgres,
  request: FastifyRequest,
  userId: string,
  action: string,
  resourceType: string,
  resourceId: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  const organizations = await db.pool.query<{ organization_id: string }>(
    `select distinct s.organization_id
       from memberships m join spaces s on s.id=m.space_id where m.user_id=$1`,
    [userId],
  );
  for (const { organization_id } of organizations.rows)
    await auditInOrganization(
      db,
      request,
      organization_id,
      action,
      resourceType,
      resourceId,
      metadata,
      userId,
    );
}

async function writeAuditEvent(
  db: Postgres,
  request: FastifyRequest,
  actor: { id: string; principalId: string | null; spaceIds: string[] } | null,
  action: string,
  resourceType: string,
  resourceId?: string,
  metadata: Record<string, unknown> = {},
  spaceId?: string,
): Promise<void> {
  const sanitizedMetadata = sanitizeAuditMetadata(metadata);
  const body =
    request.body && typeof request.body === "object"
      ? (request.body as Record<string, unknown>)
      : {};
  const requestedSpace =
    typeof body.spaceId === "string" ? body.spaceId : undefined;
  const resolvedSpace =
    spaceId ??
    (requestedSpace && actor?.spaceIds.includes(requestedSpace)
      ? requestedSpace
      : undefined) ??
    (actor?.spaceIds.length === 1 ? actor.spaceIds[0] : null);
  const candidateVaultId =
    typeof metadata.vaultId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      metadata.vaultId,
    )
      ? metadata.vaultId
      : null;
  const inserted = await db.pool.query(
    `
    with resolved_organization as (
      select s.organization_id,0 priority
        from spaces s where s.id=$1
      union all
      select s.organization_id,1 priority
        from memberships m join spaces s on s.id=m.space_id
       where m.user_id=$2
      order by priority limit 1
    )
    insert into audit_events(organization_id, space_id, actor_id, principal_id, action, resource_type,
                             resource_id, metadata, trace_id, vault_id)
    select organization_id,$1,$2,$3,$4,$5,$6,$7::jsonb,$8,
           case when exists(
             select 1 from vaults where id=$9::uuid and space_id=$1
           ) then $9::uuid else null end
      from resolved_organization
    returning id
    `,
    [
      resolvedSpace,
      actor?.id ?? null,
      actor?.principalId ?? null,
      action,
      resourceType,
      resourceId ?? null,
      JSON.stringify(sanitizedMetadata),
      request.id,
      candidateVaultId,
    ],
  );
  if (!inserted.rowCount) throw new Error("AUDIT_ORGANIZATION_UNRESOLVED");
}

const AUDIT_SENSITIVE_KEY =
  /^(?:source(?:uri|_uri|path|_path)|local(?:path|_path)|absolute(?:path|_path)|repository(?:path|_path)|root(?:path|_path)|canonical(?:path|_path)|object(?:key|_key)|endpoint|host)$/i;
const ABSOLUTE_PATH_TOKEN =
  /(?:[A-Za-z]:[\\/]|\\\\|file:\/\/|\/(?:Users|home|tmp|var)\/)[^\s"']+/g;

/** Remove host routing details before audit metadata becomes durable. */
function sanitizeAuditMetadata(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeAuditMetadata);
  if (typeof value === "string") {
    return value.replaceAll(ABSOLUTE_PATH_TOKEN, "[REDACTED_PATH]");
  }
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !AUDIT_SENSITIVE_KEY.test(key))
      .map(([key, entry]) => [key, sanitizeAuditMetadata(entry)]),
  );
}
