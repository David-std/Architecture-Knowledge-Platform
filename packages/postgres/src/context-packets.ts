import type { Postgres } from "./index.js";
import type { PostgresQueryable } from "./transactions.js";

/** A persisted ContextPacket with the request that produced it. */
export interface StoredContextPacketRow {
  id: string;
  space_id: string;
  corpus_revision: string;
  packet_hash: string;
  request: unknown;
  packet: unknown;
}

/** A persisted packet together with one of its continuation pages. */
export interface StoredContextContinuationRow extends StoredContextPacketRow {
  handle: string;
  reason: string;
  remaining_tokens: number;
  sections: unknown;
}

/** The current governance state of a document a stored packet cites. */
export interface CurrentContextDocumentRow {
  id: string;
  space_id: string;
  vault_id: string;
  path: string;
  current_revision: string;
  lifecycle: string;
  refresh_status: string;
  trust_tier: string;
  layer: string;
  type: string;
}

/** An unexpired stored packet, or undefined. */
export async function readStoredContextPacket(
  db: Postgres,
  packetId: string,
): Promise<StoredContextPacketRow | undefined> {
  const result = await db.pool.query<StoredContextPacketRow>(
    `
        select id,space_id,corpus_revision,packet_hash,request,packet
          from context_packets
         where id=$1 and (expires_at is null or expires_at > now())
         limit 1
        `,
    [packetId],
  );
  return result.rows[0];
}

/** One continuation page of an unexpired stored packet, or undefined. */
export async function readStoredContextContinuation(
  db: Postgres,
  input: { packetId: string; handle: string },
): Promise<StoredContextContinuationRow | undefined> {
  const result = await db.pool.query<StoredContextContinuationRow>(
    `
        select p.id,p.space_id,p.corpus_revision,p.packet_hash,p.request,p.packet,
               c.handle,c.reason,c.remaining_tokens,c.sections
          from context_packets p
          join context_packet_continuations c on c.packet_id=p.id
         where p.id=$1 and c.handle=$2
           and (p.expires_at is null or p.expires_at > now())
         limit 1
        `,
    [input.packetId, input.handle],
  );
  return result.rows[0];
}

/** The current state of the space's documents among `documentIds`. */
export async function readCurrentContextDocuments(
  db: Postgres,
  input: { spaceId: string; documentIds: readonly string[] },
): Promise<CurrentContextDocumentRow[]> {
  if (input.documentIds.length === 0) return [];
  const result = await db.pool.query<CurrentContextDocumentRow>(
    `
          select id,space_id,vault_id,path,current_revision,lifecycle,
                 refresh_status,trust_tier,layer,type
            from knowledge_documents
           where space_id=$1 and id=any($2::uuid[])
          `,
    [input.spaceId, input.documentIds],
  );
  return result.rows;
}

/** The space and vault of a session the user still participates in. */
export async function readContextSessionScope(
  db: Postgres,
  input: { sessionId: string; userId: string },
): Promise<{ space_id: string; vault_id: string } | undefined> {
  const sessionScope = await db.pool.query<{
    space_id: string;
    vault_id: string;
  }>(
    `select s.space_id,s.vault_id
             from agent_sessions s
             join workspace_session_participants p
               on p.session_id=s.id
              and p.user_id=$2
              and p.left_at is null
            where s.id=$1
            limit 1`,
    [input.sessionId, input.userId],
  );
  return sessionScope.rows[0];
}

/** Whether an external object reference belongs to the session and vault. */
export async function contextObjectRefExists(
  db: Postgres,
  input: { objectRefId: string; sessionId: string; vaultId: string },
): Promise<boolean> {
  const objectRef = await db.pool.query<{ id: string }>(
    `select id
               from external_object_refs
              where id=$1 and session_id=$2 and vault_id=$3
              limit 1`,
    [input.objectRefId, input.sessionId, input.vaultId],
  );
  return Boolean(objectRef.rowCount);
}

/** A principal's policy revision and state, with its parent's state. */
export async function readPrincipalPolicyState(
  db: Postgres,
  principalId: string,
): Promise<
  | { policy_revision: number; state: string; parent_state: string | null }
  | undefined
> {
  const principalState = await db.pool.query<{
    policy_revision: number;
    state: string;
    parent_state: string | null;
  }>(
    `
                  select p.policy_revision,p.state,parent.state parent_state
                    from principals p
                    left join principals parent
                      on parent.id=p.parent_principal_id
                   where p.id=$1
                   limit 1
                  `,
    [principalId],
  );
  return principalState.rows[0];
}

/** Persists the execution trace of a reasoning plan, not yet verified. */
export async function insertReasoningExecutionTrace(
  db: Postgres,
  input: {
    spaceId: string;
    actorId: string;
    principalId: string;
    requestId: string;
    vaultIds: readonly string[];
    planId: string;
    schemaVersion: number;
    intent: string;
    revisionSetHash: string;
    startedAt: string;
    completedAt: string;
    status: string;
    stepsJson: string;
    warningsJson: string;
    budgetJson: string;
  },
): Promise<void> {
  await db.pool.query(
    `insert into reasoning_execution_traces(
                       space_id,actor_id,principal_id,request_id,vault_ids,
                       plan_id,schema_version,intent,revision_set_hash,
                       started_at,completed_at,status,steps,warnings,budget
                     ) values(
                       $1,$2,$3,$4,$5::uuid[],$6,$7,$8,$9,
                       $10::timestamptz,$11::timestamptz,$12,
                       $13::jsonb,$14::jsonb,$15::jsonb
                     )`,
    [
      input.spaceId,
      input.actorId,
      input.principalId,
      input.requestId,
      input.vaultIds,
      input.planId,
      input.schemaVersion,
      input.intent,
      input.revisionSetHash,
      input.startedAt,
      input.completedAt,
      input.status,
      input.stepsJson,
      input.warningsJson,
      input.budgetJson,
    ],
  );
}

/** Marks a reasoning trace revision-verified; false unless exactly one was. */
export async function markReasoningTraceRevisionVerified(
  db: Postgres,
  input: { spaceId: string; requestId: string; planId: string },
): Promise<boolean> {
  const verifiedTrace = await db.pool.query(
    `update reasoning_execution_traces
                  set revision_verified=true
                where space_id=$1 and request_id=$2 and plan_id=$3
                  and revision_verified=false`,
    [input.spaceId, input.requestId, input.planId],
  );
  return verifiedTrace.rowCount === 1;
}

/** An unresolved contradiction cluster with all of its member documents. */
export interface MaterialConflictRow {
  id: string;
  topic: string;
  status: string;
  resolution: string | null;
  members: string[];
}

/** The unresolved contradiction clusters any of `documentIds` belongs to. */
export async function readMaterialConflicts(
  db: Postgres,
  input: {
    documentIds: readonly string[];
    spaceId: string;
    vaultIds: readonly string[];
  },
): Promise<MaterialConflictRow[]> {
  const conflicts = await db.pool.query<MaterialConflictRow>(
    `
              select c.id,c.topic,c.status,c.resolution,
                     array_agg(distinct all_members.document_id)::uuid[] members
                from contradiction_clusters c
                join contradiction_members matched
                  on matched.cluster_id=c.id
                join contradiction_members all_members
                  on all_members.cluster_id=c.id
               where matched.document_id=any($1::uuid[])
                 and c.space_id=$2
                 and c.vault_id=any($3::uuid[])
                 and c.status <> 'RESOLVED'
               group by c.id,c.topic,c.status,c.resolution
               order by c.id
              `,
    [input.documentIds, input.spaceId, input.vaultIds],
  );
  return conflicts.rows;
}

/**
 * Current, unblocked conflict counterpart documents of the space's vaults,
 * with their supporting citations and evidence locators.
 */
export async function readConflictCounterpartDocuments(
  db: Postgres,
  input: {
    documentIds: readonly string[];
    spaceId: string;
    vaultIds: readonly string[];
  },
): Promise<Record<string, unknown>[]> {
  const result = await db.pool.query<Record<string, unknown>>(
    `
              select d.id,d.space_id,d.vault_id,d.external_id,d.current_revision,
                     d.path,d.title,d.type,d.layer,d.trust_tier,d.lifecycle,
                     d.body_cache,d.refresh_status,
                     coalesce(
                       jsonb_agg(distinct jsonb_build_object(
                         'id',cited.id,'spaceId',cited.space_id,
                         'vaultId',cited.vault_id,'path',cited.path,
                         'revision',cited.current_revision
                       )) filter (where cited.id is not null),
                       '[]'::jsonb
                     ) citations,
                     coalesce(
                       jsonb_agg(distinct e.locator)
                         filter (where e.id is not null),
                       '[]'::jsonb
                     ) evidence_locators
                from knowledge_documents d
                left join knowledge_relations r
                  on r.from_document_id=d.id
                 and r.space_id=d.space_id
                 and r.relation_type in ('supports','derives_from','related_to')
                left join knowledge_documents cited
                  on cited.id=r.to_document_id
                 and cited.space_id=d.space_id
                 and cited.vault_id is not distinct from d.vault_id
                 and cited.lifecycle in ('ACTIVE','DISPUTED')
                 and cited.refresh_status not in ('STALE_BLOCKED','INVALID')
                left join document_evidence de on de.document_id=d.id
                left join evidence e
                  on e.id=de.evidence_id
                 and e.space_id=d.space_id
                 and e.vault_id is not distinct from d.vault_id
               where d.id=any($1::uuid[])
                 and d.space_id=$2
                 and d.vault_id=any($3::uuid[])
                 and d.refresh_status not in ('STALE_BLOCKED','INVALID')
               group by d.id
              `,
    [input.documentIds, input.spaceId, input.vaultIds],
  );
  return result.rows;
}

/** The layer, type and body of the space's documents among `documentIds`. */
export async function readContextDocumentDetails(
  db: Postgres,
  input: {
    documentIds: readonly string[];
    spaceId: string;
    vaultIds: readonly string[];
  },
): Promise<Record<string, unknown>[]> {
  const result = await db.pool.query<Record<string, unknown>>(
    `select id, layer, type, body_cache from knowledge_documents where id = any($1::uuid[]) and space_id=$2 and vault_id=any($3::uuid[])`,
    [input.documentIds, input.spaceId, input.vaultIds],
  );
  return result.rows;
}

/** Persists a ContextPacket with its request and scope. */
export async function insertContextPacket(
  client: PostgresQueryable,
  input: {
    packetId: string;
    spaceId: string;
    vaultId: string | null | undefined;
    actorId: string;
    sessionId: string | null | undefined;
    objectRefId: string | null | undefined;
    corpusRevision: string;
    query: string;
    packetHash: string;
    requestJson: string;
    packetJson: string;
    scopeJson: string;
  },
): Promise<void> {
  await client.query(
    `
          insert into context_packets(
            id,space_id,vault_id,actor_id,session_id,object_ref_id,
            corpus_revision,query_hash,packet_hash,request,packet,scope
          )
          values (
            $1,$2,$3,$4,$5,$6,$7,encode(digest($8,'sha256'),'hex'),
            $9,$10::jsonb,$11::jsonb,$12::jsonb
          )
          `,
    [
      input.packetId,
      input.spaceId,
      input.vaultId,
      input.actorId,
      input.sessionId,
      input.objectRefId,
      input.corpusRevision,
      input.query,
      input.packetHash,
      input.requestJson,
      input.packetJson,
      input.scopeJson,
    ],
  );
}

/** Persists one continuation page of a ContextPacket. */
export async function insertContextPacketContinuation(
  client: PostgresQueryable,
  input: {
    packetId: string;
    handle: string;
    reason: string;
    remainingTokens: number;
    sectionsJson: string;
  },
): Promise<void> {
  await client.query(
    `
            insert into context_packet_continuations(
              packet_id,handle,reason,remaining_tokens,sections
            ) values($1,$2,$3,$4,$5::jsonb)
            `,
    [
      input.packetId,
      input.handle,
      input.reason,
      input.remainingTokens,
      input.sectionsJson,
    ],
  );
}
