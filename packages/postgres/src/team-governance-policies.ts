import type { Postgres, PostgresPoolClient } from "./index.js";

/**
 * Persistence of team governance policies (migration 118). A row records a
 * team's decision for one governed action in a space, a vault or for one
 * agent principal in a vault; a missing row means the secure default. The
 * catalog, the defaults and the resolution rule live in `@akp/contracts`
 * (`team-governance-policy.ts`); the shapes here are structurally
 * compatible. Every change is audited in the same transaction.
 */

export type GovernedActionName =
  | "COMMENT"
  | "TRANSITION"
  | "CLOSE"
  | "CREATE_ISSUE"
  | "REQUEST_REVIEWERS"
  | "MERGE_PULL_REQUEST"
  | "CLOSE_PULL_REQUEST"
  | "REVIEW_DECISION"
  | "REVIEW_SELF_APPROVAL"
  | "REVIEW_PERSON_SELF_APPROVAL"
  | "AGENT_SOURCE_SUBMISSION"
  | "PERSON_TOKEN_GOVERNANCE";
export type GovernanceDecisionName = "ALLOW" | "REQUIRE_APPROVAL" | "DENY";

export interface StoredGovernancePolicyRule {
  action: GovernedActionName;
  decision: GovernanceDecisionName;
  agentPrincipalId: string | null;
  vaultId: string | null;
}

export interface TeamGovernancePolicyRecord extends StoredGovernancePolicyRule {
  spaceId: string;
  updatedByUserId: string | null;
  updatedByPrincipalId: string | null;
  updatedAt: Date;
  /** Of an agent rule: how its agent is called, and whether it still works. */
  agentName: string | null;
  agentActive: boolean;
}

function policyError(code: string, statusCode: number): Error {
  return Object.assign(new Error(code), { code, statusCode });
}

function normalize(row: Record<string, unknown>): TeamGovernancePolicyRecord {
  return {
    spaceId: String(row.space_id),
    vaultId: row.vault_id ? String(row.vault_id) : null,
    agentPrincipalId: row.agent_principal_id
      ? String(row.agent_principal_id)
      : null,
    action: String(row.action) as GovernedActionName,
    decision: String(row.decision) as GovernanceDecisionName,
    updatedByUserId: row.updated_by_user_id
      ? String(row.updated_by_user_id)
      : null,
    updatedByPrincipalId: row.updated_by_principal_id
      ? String(row.updated_by_principal_id)
      : null,
    updatedAt: new Date(String(row.updated_at)),
    agentName: row.agent_name ? String(row.agent_name) : null,
    agentActive: row.agent_active === true,
  };
}

/**
 * The rules that apply in one vault (vault and per-agent rules). A connected
 * application gets another principal with each session, and a session ends
 * when the base changes: what is said of one holds for the application. When
 * it was said twice, the last one comes first, which is the one that counts.
 */
export async function vaultGovernancePolicyRules(
  queryable: Pick<PostgresPoolClient, "query">,
  vaultId: string,
): Promise<StoredGovernancePolicyRule[]> {
  const result = await queryable.query<Record<string, unknown>>(
    `select r.space_id,r.vault_id,
            coalesce(same.id,r.agent_principal_id) agent_principal_id,
            r.action,r.decision,r.updated_by_user_id,
            r.updated_by_principal_id,r.updated_at
       from team_governance_policies r
       left join principals named on named.id=r.agent_principal_id
       left join principals same
         on same.connection_id=named.connection_id
        and same.vault_id=r.vault_id and same.state='ACTIVE'
      where r.vault_id=$1
      order by r.updated_at desc`,
    [vaultId],
  );
  return result.rows.map((row) => {
    const {
      action,
      decision,
      agentPrincipalId,
      vaultId: vault,
    } = normalize(row);
    return { action, decision, agentPrincipalId, vaultId: vault };
  });
}

/** Space rules (the person-token toggle) for the given spaces. */
export async function spaceGovernancePolicyDecisions(
  queryable: Pick<PostgresPoolClient, "query">,
  input: { spaceIds: readonly string[]; action: GovernedActionName },
): Promise<Map<string, GovernanceDecisionName>> {
  if (!input.spaceIds.length) return new Map();
  const result = await queryable.query<{ space_id: string; decision: string }>(
    `select space_id::text space_id,decision
       from team_governance_policies
      where space_id=any($1::uuid[]) and vault_id is null and action=$2`,
    [[...input.spaceIds], input.action],
  );
  return new Map(
    result.rows.map((row) => [
      row.space_id,
      row.decision as GovernanceDecisionName,
    ]),
  );
}

/** Every stored rule of a space, or of a space and one of its vaults. */
export async function listTeamGovernancePolicies(
  db: Postgres,
  input: { spaceId: string; vaultId: string | null },
): Promise<TeamGovernancePolicyRecord[]> {
  const result = await db.pool.query<Record<string, unknown>>(
    `select r.space_id,r.vault_id,r.agent_principal_id,r.action,r.decision,
            r.updated_by_user_id,r.updated_by_principal_id,r.updated_at,
            p.display_name agent_name,
            case when c.id is null then p.state='ACTIVE'
                 else c.revoked_at is null end agent_active
       from team_governance_policies r
       left join principals p on p.id=r.agent_principal_id
       left join agent_connections c on c.id=p.connection_id
      where r.space_id=$1
        and (r.vault_id is null or r.vault_id=$2)
      order by r.vault_id nulls first,r.agent_principal_id nulls first,r.action`,
    [input.spaceId, input.vaultId],
  );
  return result.rows.map(normalize);
}

/**
 * Active agent principals bound to a vault, for per-agent rules. A connected
 * application is one of them, however many sessions it has had.
 */
export async function listVaultAgentPrincipals(
  db: Postgres,
  vaultId: string,
): Promise<Array<{ id: string; displayName: string; userId: string | null }>> {
  const result = await db.pool.query<{
    id: string;
    display_name: string;
    user_id: string | null;
  }>(
    `select id::text id,display_name,user_id::text user_id from (
       select distinct on (coalesce(p.connection_id,p.id))
              p.id,p.display_name,p.user_id,p.created_at
         from principals p
         left join agent_connections c on c.id=p.connection_id
        where p.kind='AGENT_PROCESS' and p.state='ACTIVE' and p.vault_id=$1
          and c.revoked_at is null
        order by coalesce(p.connection_id,p.id),p.created_at desc) one
      order by created_at desc
      limit 200`,
    [vaultId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    displayName: row.display_name,
    userId: row.user_id,
  }));
}

async function auditPolicy(
  client: PostgresPoolClient,
  input: {
    spaceId: string;
    vaultId: string | null;
    actorUserId: string;
    actorPrincipalId: string | null;
    action: string;
    resourceId: string;
    metadata: Record<string, unknown>;
  },
): Promise<void> {
  const inserted = await client.query(
    `insert into audit_events(
       organization_id,space_id,actor_id,principal_id,action,resource_type,
       resource_id,metadata,vault_id
     )
     select s.organization_id,s.id,$2,$3,$4,'team_governance_policy',$5,
            $6::jsonb,$7
       from spaces s where s.id=$1`,
    [
      input.spaceId,
      input.actorUserId,
      input.actorPrincipalId,
      input.action,
      input.resourceId,
      JSON.stringify({ vaultId: input.vaultId, ...input.metadata }),
      input.vaultId,
    ],
  );
  if (!inserted.rowCount) {
    throw policyError("AUDIT_ORGANIZATION_UNRESOLVED", 500);
  }
}

/** Matches exactly one rule's scope ($1 space, $2 vault, $3 agent). */
const RULE_SCOPE = `space_id=$1
  and vault_id is not distinct from $2::uuid
  and agent_principal_id is not distinct from $3::uuid`;

function resourceIdOf(input: {
  spaceId: string;
  vaultId: string | null;
  agentPrincipalId: string | null;
  action: string;
}): string {
  return `${input.vaultId ?? `space:${input.spaceId}`}:${input.agentPrincipalId ?? "*"}:${input.action}`;
}

/**
 * Stores one rule (validated by the caller against the contracts catalog)
 * and audits the previous and the new decision. An agent rule must name an
 * active agent principal bound to that vault.
 */
export async function upsertTeamGovernancePolicy(
  db: Postgres,
  input: StoredGovernancePolicyRule & {
    spaceId: string;
    actorUserId: string;
    actorPrincipalId: string | null;
    /** Recorded when the admin acknowledged the relaxation warning. */
    acknowledgedWarning?: boolean;
  },
): Promise<TeamGovernancePolicyRecord> {
  const client = await db.pool.connect();
  try {
    await client.query("begin");
    if (input.agentPrincipalId) {
      const principal = await client.query(
        `select 1 from principals
          where id=$1 and state='ACTIVE' and kind='AGENT_PROCESS'
            and vault_id=$2`,
        [input.agentPrincipalId, input.vaultId],
      );
      if (!principal.rowCount) {
        throw policyError("GOVERNANCE_AGENT_PRINCIPAL_NOT_FOUND", 404);
      }
      // Said of the same application in an earlier session: this one counts.
      await client.query(
        `delete from team_governance_policies r
          using principals before, principals now
          where r.vault_id=$2 and r.action=$3 and now.id=$1
            and before.id=r.agent_principal_id and before.id<>now.id
            and before.connection_id=now.connection_id`,
        [input.agentPrincipalId, input.vaultId, input.action],
      );
    }
    const previous = await client.query<{ decision: string }>(
      `select decision from team_governance_policies
        where ${RULE_SCOPE} and action=$4
        for update`,
      [input.spaceId, input.vaultId, input.agentPrincipalId, input.action],
    );
    const conflictTarget =
      input.vaultId === null
        ? "(space_id,action) where vault_id is null"
        : input.agentPrincipalId === null
          ? "(vault_id,action) where vault_id is not null and agent_principal_id is null"
          : "(vault_id,agent_principal_id,action) where agent_principal_id is not null";
    const saved = await client.query<Record<string, unknown>>(
      `insert into team_governance_policies(
         space_id,vault_id,agent_principal_id,action,decision,
         updated_by_user_id,updated_by_principal_id
       ) values($1,$2,$3,$4,$5,$6,$7)
       on conflict ${conflictTarget} do update
         set decision=excluded.decision,
             updated_by_user_id=excluded.updated_by_user_id,
             updated_by_principal_id=excluded.updated_by_principal_id,
             updated_at=now()
       returning *`,
      [
        input.spaceId,
        input.vaultId,
        input.agentPrincipalId,
        input.action,
        input.decision,
        input.actorUserId,
        input.actorPrincipalId,
      ],
    );
    await auditPolicy(client, {
      spaceId: input.spaceId,
      vaultId: input.vaultId,
      actorUserId: input.actorUserId,
      actorPrincipalId: input.actorPrincipalId,
      action: "team_policy.update",
      resourceId: resourceIdOf(input),
      metadata: {
        governedAction: input.action,
        agentPrincipalId: input.agentPrincipalId,
        previousDecision: previous.rows[0]?.decision ?? null,
        decision: input.decision,
        ...(input.acknowledgedWarning ? { acknowledgedWarning: true } : {}),
      },
    });
    await client.query("commit");
    return normalize(saved.rows[0]!);
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

/** Removes one rule, so the default (or the vault rule) applies again. */
export async function deleteTeamGovernancePolicy(
  db: Postgres,
  input: {
    spaceId: string;
    vaultId: string | null;
    agentPrincipalId: string | null;
    action: GovernedActionName;
    actorUserId: string;
    actorPrincipalId: string | null;
  },
): Promise<{ removed: boolean }> {
  const client = await db.pool.connect();
  try {
    await client.query("begin");
    const removed = await client.query<{ decision: string }>(
      `delete from team_governance_policies
        where ${RULE_SCOPE} and action=$4
        returning decision`,
      [input.spaceId, input.vaultId, input.agentPrincipalId, input.action],
    );
    if (removed.rowCount) {
      await auditPolicy(client, {
        spaceId: input.spaceId,
        vaultId: input.vaultId,
        actorUserId: input.actorUserId,
        actorPrincipalId: input.actorPrincipalId,
        action: "team_policy.reset",
        resourceId: resourceIdOf(input),
        metadata: {
          governedAction: input.action,
          agentPrincipalId: input.agentPrincipalId,
          previousDecision: removed.rows[0]?.decision ?? null,
        },
      });
    }
    await client.query("commit");
    return { removed: Boolean(removed.rowCount) };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}
