import type { Postgres } from "./index.js";

/** One audit event as the audit stream lists it. */
export interface AuditEventRow {
  id: string;
  organization_id: string | null;
  space_id: string | null;
  actor_id: string | null;
  principal_id: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  metadata: unknown;
  trace_id: string | null;
  created_at: Date;
  vault_id: string | null;
}

/**
 * Actions about who belongs where and what is connected. They are not of any
 * vault, so these alone are listed without one: another event with no vault
 * may be about one that the reader must not learn of.
 */
const ADMINISTRATIVE = "^(organization|space|invitation|connection)[.]";

/** The organizations a person runs, whose own events they may read. */
export async function administeredOrganizationIds(
  db: Postgres,
  userId: string,
): Promise<string[]> {
  const result = await db.pool.query<{ organization_id: string }>(
    `select organization_id from organization_memberships
      where user_id=$1 and role in ('OWNER','ADMIN')`,
    [userId],
  );
  return result.rows.map((row) => row.organization_id);
}

/**
 * One page of audit events, newest first: those of the given vaults, and the
 * administrative ones of the given spaces and organizations. Optionally
 * before an event id and filtered by action and resource.
 */
export async function listAuditEvents(
  db: Postgres,
  input: {
    spaceIds: readonly string[];
    vaultIds: readonly string[];
    organizationIds: readonly string[];
    before: number | null;
    action: string | null;
    resourceType: string | null;
    resourceId: string | null;
    limit: number;
  },
): Promise<AuditEventRow[]> {
  const result = await db.pool.query<AuditEventRow>(
    `
        select id,organization_id,space_id,actor_id,principal_id,action,
               resource_type,resource_id,metadata,trace_id,created_at,vault_id
          from audit_events event
         where (
             (space_id=any($1::uuid[]) and vault_id=any($2::uuid[]))
             or (space_id=any($1::uuid[]) and vault_id is null
                 and action ~ $8)
             or (space_id is null and organization_id=any($9::uuid[])
                 and action ~ $8
                 -- What a person does with their own access is kept in each
                 -- organization they are in; who runs several sees it once.
                 and not exists (
                   select 1 from audit_events twin
                    where twin.id < event.id
                      and twin.space_id is null
                      and twin.organization_id=any($9::uuid[])
                      and twin.action=event.action
                      and twin.resource_id=event.resource_id
                      and twin.trace_id=event.trace_id
                      and twin.created_at > event.created_at - interval '1 minute'
                 ))
           )
           and ($3::bigint is null or id < $3)
           and ($4::text is null or action=$4)
           and ($5::text is null or resource_type=$5)
           and ($6::text is null or resource_id=$6)
         order by id desc limit $7
        `,
    [
      input.spaceIds,
      input.vaultIds,
      input.before,
      input.action,
      input.resourceType,
      input.resourceId,
      input.limit,
      ADMINISTRATIVE,
      input.organizationIds,
    ],
  );
  return result.rows;
}
