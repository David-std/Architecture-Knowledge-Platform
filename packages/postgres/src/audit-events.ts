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
 * One page of audit events of the given spaces and vaults, newest first,
 * optionally before an event id and filtered by action and resource.
 */
export async function listAuditEvents(
  db: Postgres,
  input: {
    spaceIds: readonly string[];
    vaultIds: readonly string[];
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
          from audit_events
         where space_id=any($1::uuid[])
           and vault_id=any($2::uuid[])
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
    ],
  );
  return result.rows;
}
