import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  FIXED_GOVERNANCE_RULES,
  GOVERNANCE_DECISIONS,
  GOVERNED_ACTIONS,
  GOVERNED_ACTION_CATALOG,
  GovernancePolicyError,
  assertGovernancePolicyRule,
  resolveGovernedActionDecision,
  type GovernanceDecision,
} from "@akp/contracts";
import {
  deleteTeamGovernancePolicy,
  listTeamGovernancePolicies,
  listVaultAgentPrincipals,
  resolveAuthorizedVaultScope,
  upsertTeamGovernancePolicy,
  type Postgres,
} from "@akp/postgres";
import {
  actorOf,
  hasUnrestrictedPathAccess,
  requirePermission,
} from "../auth.js";

/**
 * Team governance policies (owner decision 2026-12-20): every governed
 * action with its secure default and the team's current setting, per space,
 * vault and agent principal. Reading and changing them needs admin over the
 * whole vault (space actions: unrestricted admin in the space). Changes are
 * a governance action (no person API token unless the team allows it) and
 * are audited with the previous decision.
 */

const UUID = z.string().guid();

const ScopeQuery = z
  .object({ spaceId: UUID, vaultId: UUID.optional() })
  .strict();

const RuleScope = z
  .object({
    spaceId: UUID,
    vaultId: UUID.nullable().default(null),
    agentPrincipalId: UUID.nullable().default(null),
    action: z.enum(GOVERNED_ACTIONS),
  })
  .strict();

const PutBody = RuleScope.extend({
  decision: z.enum(GOVERNANCE_DECISIONS),
  /** Required to allow person API tokens to run governance actions. */
  acknowledgeRisk: z.boolean().optional(),
}).strict();

const STRICTNESS: Record<GovernanceDecision, number> = {
  ALLOW: 0,
  REQUIRE_APPROVAL: 1,
  DENY: 2,
};

async function requireScopeAdmin(
  db: Postgres,
  request: FastifyRequest,
  reply: FastifyReply,
  spaceId: string,
  vaultId: string | null,
): Promise<boolean> {
  const actor = actorOf(request);
  if (!actor) {
    await reply.code(401).send({ code: "AUTH_REQUIRED" });
    return false;
  }
  if (!hasUnrestrictedPathAccess(actor, spaceId, "admin")) {
    await reply.code(403).send({ code: "SPACE_ACCESS_DENIED" });
    return false;
  }
  if (vaultId === null) return true;
  try {
    const scope = await resolveAuthorizedVaultScope(db, {
      userId: actor.id,
      spaceId,
      permission: "admin",
      vaultId,
      vaultIds: [vaultId],
      federated: false,
    });
    if (
      scope.vaultIds.length === 1 &&
      scope.vaultIds[0] === vaultId &&
      scope.accessByVault[vaultId]?.pathPrefix === null
    ) {
      return true;
    }
  } catch {
    // Fall through to the uniform denial.
  }
  await reply.code(403).send({ code: "VAULT_ACCESS_DENIED" });
  return false;
}

function errorReply(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof GovernancePolicyError) {
    return reply.code(422).send({ code: error.code });
  }
  const coded = error as { code?: unknown; statusCode?: unknown };
  if (
    typeof coded?.code === "string" &&
    typeof coded.statusCode === "number" &&
    coded.statusCode < 500
  ) {
    return reply.code(coded.statusCode).send({ code: coded.code });
  }
  throw error;
}

export function registerTeamPolicyRoutes(
  app: FastifyInstance,
  db: Postgres,
): void {
  app.get(
    "/v1/team-policies",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      const parsed = ScopeQuery.safeParse(request.query);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "INVALID_TEAM_POLICY_QUERY",
          issues: parsed.error.issues,
        });
      }
      const spaceId = parsed.data.spaceId;
      const vaultId = parsed.data.vaultId ?? null;
      if (!(await requireScopeAdmin(db, request, reply, spaceId, vaultId)))
        return;
      const rules = await listTeamGovernancePolicies(db, { spaceId, vaultId });
      const scopeRule = (action: string) =>
        rules.find(
          (rule) => rule.action === action && rule.agentPrincipalId === null,
        ) ?? null;
      const actions = GOVERNED_ACTIONS.filter(
        (action) =>
          vaultId !== null || GOVERNED_ACTION_CATALOG[action].scope === "SPACE",
      ).map((action) => {
        const descriptor = GOVERNED_ACTION_CATALOG[action];
        const current = scopeRule(action);
        return {
          ...descriptor,
          decisions: [...descriptor.decisions],
          ...(descriptor.providers
            ? { providers: [...descriptor.providers] }
            : {}),
          currentDecision: current?.decision ?? null,
          effectiveDecision: resolveGovernedActionDecision(
            rules.filter((rule) =>
              descriptor.scope === "SPACE"
                ? rule.vaultId === null
                : rule.vaultId === vaultId,
            ),
            action,
            null,
          ),
          updatedAt: current?.updatedAt.toISOString() ?? null,
        };
      });
      return {
        spaceId,
        vaultId,
        actions,
        agentRules: rules
          .filter((rule) => rule.agentPrincipalId !== null)
          .map((rule) => ({
            agentPrincipalId: rule.agentPrincipalId,
            agentName: rule.agentName,
            agentActive: rule.agentActive,
            action: rule.action,
            decision: rule.decision,
            updatedAt: rule.updatedAt.toISOString(),
          })),
        agents: vaultId ? await listVaultAgentPrincipals(db, vaultId) : [],
        fixedRules: FIXED_GOVERNANCE_RULES.map((rule) => ({ ...rule })),
      };
    },
  );

  app.put(
    "/v1/team-policies",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      const parsed = PutBody.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "INVALID_TEAM_POLICY",
          issues: parsed.error.issues,
        });
      }
      const rule = parsed.data;
      try {
        assertGovernancePolicyRule(rule);
      } catch (error) {
        return errorReply(reply, error);
      }
      if (
        !(await requireScopeAdmin(
          db,
          request,
          reply,
          rule.spaceId,
          rule.vaultId,
        ))
      )
        return;
      const descriptor = GOVERNED_ACTION_CATALOG[rule.action];
      const relaxed =
        STRICTNESS[rule.decision] < STRICTNESS[descriptor.defaultDecision];
      if (
        rule.action === "PERSON_TOKEN_GOVERNANCE" &&
        rule.decision === "ALLOW" &&
        rule.acknowledgeRisk !== true
      ) {
        return reply.code(422).send({
          code: "TEAM_POLICY_RISK_ACKNOWLEDGEMENT_REQUIRED",
          warning: descriptor.relaxationRisk,
        });
      }
      const actor = actorOf(request)!;
      try {
        const saved = await upsertTeamGovernancePolicy(db, {
          spaceId: rule.spaceId,
          vaultId: rule.vaultId,
          agentPrincipalId: rule.agentPrincipalId,
          action: rule.action,
          decision: rule.decision,
          actorUserId: actor.id,
          actorPrincipalId: actor.principalId,
          acknowledgedWarning: relaxed && rule.acknowledgeRisk === true,
        });
        return {
          ...saved,
          updatedAt: saved.updatedAt.toISOString(),
          defaultDecision: descriptor.defaultDecision,
          relaxed,
          ...(relaxed && descriptor.relaxationRisk
            ? { warning: descriptor.relaxationRisk }
            : {}),
        };
      } catch (error) {
        return errorReply(reply, error);
      }
    },
  );

  app.delete(
    "/v1/team-policies",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      const parsed = RuleScope.safeParse(request.query);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "INVALID_TEAM_POLICY",
          issues: parsed.error.issues,
        });
      }
      const rule = parsed.data;
      try {
        assertGovernancePolicyRule({
          ...rule,
          decision: GOVERNED_ACTION_CATALOG[rule.action].defaultDecision,
        });
      } catch (error) {
        return errorReply(reply, error);
      }
      if (
        !(await requireScopeAdmin(
          db,
          request,
          reply,
          rule.spaceId,
          rule.vaultId,
        ))
      )
        return;
      const actor = actorOf(request)!;
      const result = await deleteTeamGovernancePolicy(db, {
        ...rule,
        actorUserId: actor.id,
        actorPrincipalId: actor.principalId,
      });
      return {
        ...result,
        action: rule.action,
        defaultDecision: GOVERNED_ACTION_CATALOG[rule.action].defaultDecision,
      };
    },
  );
}
