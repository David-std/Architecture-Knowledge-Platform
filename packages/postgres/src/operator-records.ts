import type { Postgres } from "./index.js";
import { SERVABLE_EXTERNAL_REF_PREDICATE } from "./source-connectors.js";

type Row = Record<string, unknown>;

/** The spaces and vaults an operator read is authorized for. */
export interface OperatorScope {
  spaces: readonly string[];
  vaultIds: readonly string[];
}

/** The spaces, vaults, members, principals and credentials of a team. */
export interface OperatorTeamRecords {
  spaces: Row[];
  vaults: Row[];
  memberships: Row[];
  vaultMemberships: Row[];
  principals: Row[];
  apiTokens: Row[];
  credentials: Row[];
}

/** Reads the team records of the authorized spaces and vaults concurrently. */
export async function readOperatorTeamRecords(
  db: Postgres,
  scope: OperatorScope,
): Promise<OperatorTeamRecords> {
  const [
    spaces,
    vaults,
    memberships,
    vaultMemberships,
    principals,
    apiTokens,
    credentials,
  ] = await Promise.all([
    db.pool.query<Row>(
      `select id,organization_id,slug,name,visibility,model_residency,
                    created_at
               from spaces
              where id=any($1::uuid[])
              order by name,id`,
      [scope.spaces],
    ),
    db.pool.query<Row>(
      `select id,space_id,vault_key,name,visibility,enabled,
                    current_revision,created_at
               from vaults
              where id=any($1::uuid[])
              order by name,id`,
      [scope.vaultIds],
    ),
    db.pool.query<Row>(
      `select m.id,m.user_id,m.space_id,m.role,m.path_prefix,
                    u.email,u.display_name
               from memberships m
               join users u on u.id=m.user_id
              where m.space_id=any($1::uuid[])
              order by u.display_name,m.space_id,m.role,m.path_prefix nulls first`,
      [scope.spaces],
    ),
    db.pool.query<Row>(
      `select vm.id,vm.user_id,vm.vault_id,vm.role,vm.path_prefix,
                    vm.permissions,vm.enabled,u.email,u.display_name
               from vault_memberships vm
               join users u on u.id=vm.user_id
              where vm.vault_id=any($1::uuid[])
              order by u.display_name,vm.vault_id,vm.role,vm.path_prefix nulls first`,
      [scope.vaultIds],
    ),
    db.pool.query<Row>(
      `select distinct p.id,p.kind,p.user_id,p.parent_principal_id,
                    p.session_id,p.vault_id,p.display_name,p.allowed_actions,
                    p.policy_revision,p.state,p.created_at,p.revoked_at
               from principals p
               left join agent_sessions s on s.id=p.session_id
              where (
                p.user_id in (
                  select m.user_id from memberships m
                   where m.space_id=any($1::uuid[])
                )
              ) or p.vault_id=any($2::uuid[])
                 or (
                   s.space_id=any($1::uuid[])
                   and s.vault_id=any($2::uuid[])
                 )
              order by p.kind,p.display_name,p.id`,
      [scope.spaces, scope.vaultIds],
    ),
    db.pool.query<Row>(
      `select t.id,t.user_id,t.label,t.scopes,t.expires_at,t.revoked_at,
                    t.created_at,u.email,u.display_name
               from api_tokens t
               join users u on u.id=t.user_id
              where exists(
                select 1 from memberships m
                 where m.user_id=t.user_id
                   and m.space_id=any($1::uuid[])
              )
              order by t.created_at desc,t.id`,
      [scope.spaces],
    ),
    db.pool.query<Row>(
      `select c.id,c.principal_id,c.user_id,c.label,c.scopes,
                    c.allowed_actions,c.policy_revision,c.expires_at,
                    c.revoked_at,c.created_at,p.kind principal_kind,
                    p.vault_id,p.session_id,p.display_name principal_name,
                    p.state principal_state,p.user_id owner_user_id,
                    owner.email owner_email,owner.display_name owner_display_name
               from principal_credentials c
               join principals p on p.id=c.principal_id
               left join users owner on owner.id=p.user_id
              where p.vault_id=any($1::uuid[])
              order by c.created_at desc,c.id`,
      [scope.vaultIds],
    ),
  ]);
  return {
    spaces: spaces.rows,
    vaults: vaults.rows,
    memberships: memberships.rows,
    vaultMemberships: vaultMemberships.rows,
    principals: principals.rows,
    apiTokens: apiTokens.rows,
    credentials: credentials.rows,
  };
}

/** An API token's declared scopes and revocation, by id. */
export async function readApiTokenScopes(
  db: Postgres,
  tokenId: string,
): Promise<
  { id: string; scopes: unknown; revoked_at: Date | null } | undefined
> {
  const token = await db.pool.query<{
    id: string;
    scopes: unknown;
    revoked_at: Date | null;
  }>(
    `select id,scopes,revoked_at
             from api_tokens
            where id=$1`,
    [tokenId],
  );
  return token.rows[0];
}

/** Revokes an API token, keeping an earlier revocation time. */
export async function revokeApiToken(
  db: Postgres,
  tokenId: string,
): Promise<void> {
  await db.pool.query(
    `update api_tokens
              set revoked_at=coalesce(revoked_at,now())
            where id=$1`,
    [tokenId],
  );
}

/** The space a vault belongs to, or null for an unknown vault. */
export async function readVaultSpaceId(
  db: Postgres,
  vaultId: string,
): Promise<string | null> {
  const vault = await db.pool.query<{ space_id: string }>(
    "select space_id from vaults where id=$1",
    [vaultId],
  );
  return vault.rows[0]?.space_id ?? null;
}

/** An agent-process credential within the given vaults. */
export async function readAgentProcessCredential(
  db: Postgres,
  input: { credentialId: string; vaultIds: readonly string[] },
): Promise<
  | {
      principal_id: string;
      vault_id: string;
      space_id: string;
      scopes: unknown;
    }
  | undefined
> {
  const credential = await db.pool.query<{
    principal_id: string;
    vault_id: string;
    space_id: string;
    scopes: unknown;
  }>(
    `select c.principal_id,c.scopes,p.vault_id,v.space_id
           from principal_credentials c
           join principals p on p.id=c.principal_id
           join vaults v on v.id=p.vault_id
          where c.id=$1
            and p.kind='AGENT_PROCESS'
            and p.vault_id=any($2::uuid[])
          limit 1`,
    [input.credentialId, input.vaultIds],
  );
  return credential.rows[0];
}

/** The work, review, assurance, session and freshness view of a workspace. */
export interface OperatorWorkspaceRecords {
  projects: Row[];
  workObjects: Row[];
  reviews: Row[];
  findings: Row[];
  sessions: Row[];
  claims: Row[];
  handoffs: Row[];
  indexes: Row[];
  connectors: Row[];
  federation: Row[];
}

/** Reads the workspace records of the authorized vaults concurrently. */
export async function readOperatorWorkspaceRecords(
  db: Postgres,
  scope: OperatorScope,
): Promise<OperatorWorkspaceRecords> {
  const [
    projects,
    workObjects,
    reviews,
    findings,
    sessions,
    claims,
    handoffs,
    indexes,
    connectors,
    federation,
  ] = await Promise.all([
    db.pool.query<Row>(
      `select id,space_id,vault_id,slug,
                  metadata-'rootPath'-'repositoryPath'-'localPath' metadata,
                  created_at
             from projects
            where space_id=any($1::uuid[]) and vault_id=any($2::uuid[])
            order by created_at desc
            limit 20`,
      [scope.spaces, scope.vaultIds],
    ),
    db.pool.query<Row>(
      `select r.id,r.space_id,r.vault_id,r.provider,r.object_type,
                  r.external_id,r.title,r.authority,r.source_revision,
                  r.work_object_class,r.metadata,r.observed_at,r.updated_at
             from external_object_refs r
            where r.space_id=any($1::uuid[]) and r.vault_id=any($2::uuid[])
              and r.work_object_class is not null
              and ${SERVABLE_EXTERNAL_REF_PREDICATE}
            order by r.updated_at desc,r.id
            limit 80`,
      [scope.spaces, scope.vaultIds],
    ),
    db.pool.query<Row>(
      `select id,space_id,vault_id,status,base_commit,head_commit,
                  decision_at,decision_reason,created_at,updated_at
             from reviews
            where space_id=any($1::uuid[]) and vault_id=any($2::uuid[])
              and status in ('PENDING','CHANGES_REQUESTED')
            order by created_at desc
            limit 30`,
      [scope.spaces, scope.vaultIds],
    ),
    db.pool.query<Row>(
      `select id,space_id,vault_id,severity,category,detector,code,summary,
                  status,proposed_action,target_ids,last_seen_at
             from assurance_findings
            where space_id=any($1::uuid[]) and vault_id=any($2::uuid[])
              and status in ('OPEN','ACKNOWLEDGED')
            order by
              case severity
                when 'CRITICAL' then 1
                when 'HIGH' then 2
                when 'MEDIUM' then 3
                when 'LOW' then 4
                else 5
              end,
              last_seen_at desc
            limit 30`,
      [scope.spaces, scope.vaultIds],
    ),
    db.pool.query<Row>(
      `select s.id,s.space_id,s.vault_id,s.project_id,s.purpose,s.state,
                  s.created_at,s.updated_at,
                  r.revision_set_hash,r.pinned_at,
                  count(p.user_id) filter (
                    where p.left_at is null
                      and (
                        p.presence_expires_at is null
                        or p.presence_expires_at>now()
                      )
                  )::int active_participants
             from agent_sessions s
             left join workspace_context_revision_sets r on r.session_id=s.id
             left join workspace_session_participants p on p.session_id=s.id
            where s.space_id=any($1::uuid[]) and s.vault_id=any($2::uuid[])
              and coalesce(s.state->>'workStatus','OPEN') not in (
                'COMPLETED','ABANDONED'
              )
              and coalesce(s.state->>'createdBy','')<>'connection'
            group by s.id,r.revision_set_hash,r.pinned_at
            order by s.updated_at desc
            limit 30`,
      [scope.spaces, scope.vaultIds],
    ),
    db.pool.query<Row>(
      `select c.id,c.session_id,c.work_key,c.status,c.fencing_token,
                  c.lease_expires_at,c.updated_at,s.space_id,s.vault_id,
                  p.kind owner_principal_kind,p.display_name owner_principal_label
             from workspace_claims c
             join agent_sessions s on s.id=c.session_id
             join principals p on p.id=c.owner_principal_id
            where s.space_id=any($1::uuid[]) and s.vault_id=any($2::uuid[])
              and c.status='ACTIVE'
            order by c.lease_expires_at,c.updated_at desc
            limit 40`,
      [scope.spaces, scope.vaultIds],
    ),
    db.pool.query<Row>(
      `select e.id,e.session_id,e.space_id,e.vault_id,e.claim_id,e.payload,
                  e.created_at
             from workspace_events e
            where e.space_id=any($1::uuid[]) and e.vault_id=any($2::uuid[])
              and e.event_type='CLAIM_HANDOFF'
            order by e.created_at desc,e.id desc
            limit 20`,
      [scope.spaces, scope.vaultIds],
    ),
    db.pool.query<Row>(
      `select vault_id,corpus_revision,lexical_revision,vector_revision,
                  graph_revision,context_pack_revision,status,warnings,
                  updated_at
             from vault_index_revisions
            where space_id=any($1::uuid[]) and vault_id=any($2::uuid[])
            order by vault_id`,
      [scope.spaces, scope.vaultIds],
    ),
    db.pool.query<Row>(
      `select r.vault_id,r.state,count(*)::int count,
                  count(*) filter (
                    where exists (
                      select 1
                        from source_connector_events e
                       where e.connector_id=r.id
                         and e.status in ('PENDING','REJECTED')
                    )
                  )::int attention
             from source_connector_registrations r
            where r.space_id=any($1::uuid[]) and r.vault_id=any($2::uuid[])
            group by r.vault_id,r.state
            order by r.vault_id,r.state`,
      [scope.spaces, scope.vaultIds],
    ),
    db.pool.query<Row>(
      `select space_id,trust_state,discovery_mode,count(*)::int count,
                  max(last_seen_at) last_seen_at,
                  count(*) filter(where failure_count>0)::int degraded,
                  count(*) filter(
                    where circuit_open_until is not null
                      and circuit_open_until>now()
                  )::int circuit_open,
                  array_remove(
                    array_agg(distinct last_failure_code order by last_failure_code),
                    null
                  ) failure_codes
             from context_fabric_peers
            where space_id=any($1::uuid[])
            group by space_id,trust_state,discovery_mode
            order by space_id,trust_state,discovery_mode`,
      [scope.spaces],
    ),
  ]);
  return {
    projects: projects.rows,
    workObjects: workObjects.rows,
    reviews: reviews.rows,
    findings: findings.rows,
    sessions: sessions.rows,
    claims: claims.rows,
    handoffs: handoffs.rows,
    indexes: indexes.rows,
    connectors: connectors.rows,
    federation: federation.rows,
  };
}

/**
 * Knowledge documents and active federated graph nodes, the ones with most
 * relations first: a part of a graph is of use only when its elements are
 * connected to each other.
 */
export async function readOperatorGraphNodes(
  db: Postgres,
  input: {
    spaces: readonly string[];
    vaultIds: readonly string[];
    limit: number;
  },
): Promise<{ knowledgeNodes: Row[]; federatedNodes: Row[] }> {
  const [knowledgeNodesResult, federatedNodesResult] = await Promise.all([
    db.pool.query<Row>(
      `
          with degree as (
            select id,count(*)::int relations from (
              select from_document_id id from knowledge_relations
               where space_id=any($1::uuid[])
              union all
              select to_document_id from knowledge_relations
               where space_id=any($1::uuid[])
            ) ends group by id
          )
          select d.id,d.space_id,d.vault_id,d.external_id,d.path,d.title,d.type,
                 d.layer,d.lifecycle,d.trust_tier,d.refresh_status,
                 d.current_revision,d.updated_at,
                 coalesce(degree.relations,0) relations
            from knowledge_documents d
            left join degree on degree.id=d.id
           where d.space_id=any($1::uuid[]) and d.vault_id=any($2::uuid[])
             and d.lifecycle <> 'DELETED_TOMBSTONE'
           order by relations desc,d.updated_at desc,d.id
           limit $3
          `,
      [input.spaces, input.vaultIds, input.limit],
    ),
    db.pool.query<Row>(
      `
          with active as (
            select id from federated_graph_projection_revisions
             where space_id=any($1::uuid[]) and vault_id=any($2::uuid[])
               and lifecycle='ACTIVE'
          ), degree as (
            select ends.id,count(*)::int relations
              from active
              join federated_graph_projection_edges pe
                on pe.projection_revision_id=active.id
              join federated_graph_edges e on e.id=pe.edge_id
              join federated_graph_relationship_assertions a
                on a.id=e.assertion_id and a.space_id=e.space_id
             cross join lateral (values (a.from_node_id),(a.to_node_id)) ends(id)
             group by ends.id
          )
          select distinct
                 n.id,n.space_id,n.vault_id,n.graph_domain,n.scope_id,n.kind,
                 n.canonical_key,n.revision,n.authorization_path,n.payload,
                 p.lifecycle projection_lifecycle,p.freshness,
                 p.updated_at projection_updated_at,
                 coalesce(degree.relations,0) relations
            from federated_graph_projection_revisions p
            join federated_graph_projection_nodes pn
              on pn.projection_revision_id=p.id
            join federated_graph_nodes n on n.id=pn.node_id
            left join degree on degree.id=n.id
           where p.space_id=any($1::uuid[])
             and p.vault_id=any($2::uuid[])
             and n.vault_id=any($2::uuid[])
             and p.lifecycle='ACTIVE'
           order by relations desc,p.updated_at desc,n.id
           limit $3
          `,
      [input.spaces, input.vaultIds, input.limit],
    ),
  ]);
  return {
    knowledgeNodes: knowledgeNodesResult.rows,
    federatedNodes: federatedNodesResult.rows,
  };
}

/**
 * The knowledge relations and federated graph edges among the selected
 * nodes, the federated ones current now or valid at `asOf`.
 */
export async function readOperatorGraphEdges(
  db: Postgres,
  input: {
    knowledgeIds: readonly string[];
    federatedIds: readonly string[];
    spaces: readonly string[];
    vaultIds: readonly string[];
    asOf: string | null;
  },
): Promise<{ knowledgeEdges: Row[]; federatedEdges: Row[] }> {
  const [knowledgeEdgesResult, federatedEdgesResult] = await Promise.all([
    input.knowledgeIds.length === 0
      ? Promise.resolve({ rows: [] as Row[] })
      : db.pool.query<Row>(
          `
              select r.id,r.from_document_id "from",r.to_document_id "to",
                     r.relation_type "type",r.weight,r.provenance
                from knowledge_relations r
                join knowledge_documents source on source.id=r.from_document_id
                join knowledge_documents target on target.id=r.to_document_id
               where r.space_id=any($2::uuid[])
                 and source.vault_id=any($3::uuid[])
                 and target.vault_id=source.vault_id
                 and r.from_document_id=any($1::uuid[])
                 and r.to_document_id=any($1::uuid[])
               order by r.relation_type,r.from_document_id,r.to_document_id
              `,
          [input.knowledgeIds, input.spaces, input.vaultIds],
        ),
    input.federatedIds.length === 0
      ? Promise.resolve({ rows: [] as Row[] })
      : db.pool.query<Row>(
          `
              select distinct
                     e.id,a.from_node_id "from",a.to_node_id "to",
                     a.relation_type "type",a.owner_graph_domain,
                     a.derivation,a.confidence,a.source_ids,a.evidence_ids,
                     a.locator_refs,a.provenance_revision,a.support_set_id,
                     a.valid_from,a.valid_to,a.recorded_at,
                     a.lifecycle assertion_lifecycle
                from federated_graph_projection_revisions p
                join federated_graph_projection_edges pe
                  on pe.projection_revision_id=p.id
                join federated_graph_edges e on e.id=pe.edge_id
                join federated_graph_relationship_assertions a
                  on a.id=e.assertion_id and a.space_id=e.space_id
               where p.space_id=any($2::uuid[])
                 and p.vault_id=any($3::uuid[])
                 and p.lifecycle='ACTIVE'
                 and a.from_node_id=any($1::uuid[])
                 and a.to_node_id=any($1::uuid[])
                 and (
                   (
                     $4::timestamptz is null
                     and a.lifecycle in ('ACTIVE','DISPUTED')
                     and (a.valid_from is null or a.valid_from<=now())
                     and (a.valid_to is null or a.valid_to>now())
                   )
                   or (
                     $4::timestamptz is not null
                     and (a.valid_from is null or a.valid_from<=$4::timestamptz)
                     and (a.valid_to is null or a.valid_to>$4::timestamptz)
                   )
                 )
               order by a.owner_graph_domain,a.relation_type,e.id
              `,
          [input.federatedIds, input.spaces, input.vaultIds, input.asOf],
        ),
  ]);
  return {
    knowledgeEdges: knowledgeEdgesResult.rows,
    federatedEdges: federatedEdgesResult.rows,
  };
}

/** A source of the authorized vaults, for the operator lineage view. */
export async function readOperatorSource(
  db: Postgres,
  input: { sourceId: string } & OperatorScope,
): Promise<Row | undefined> {
  const source = await db.pool.query<Row>(
    `
        select id,space_id,vault_id,title,media_type,sha256,byte_size,status,
               metadata,created_at
          from sources
         where id=$1 and space_id=any($2::uuid[]) and vault_id=any($3::uuid[])
        `,
    [input.sourceId, input.spaces, input.vaultIds],
  );
  return source.rows[0];
}

/** A source's artifacts, evidence, derived documents and reviews. */
export async function readOperatorSourceLineage(
  db: Postgres,
  input: {
    sourceId: string;
    spaceId: unknown;
    vaultId: unknown;
    sha256: unknown;
  },
): Promise<{
  artifacts: Row[];
  evidence: Row[];
  descendants: Row[];
  reviews: Row[];
}> {
  const [artifacts, evidence, descendants, reviews] = await Promise.all([
    db.pool.query<Row>(
      `
          select id,kind,source_hash,extractor,extractor_version,quality,metadata,
                 document_artifact,artifact_schema_version,structured_content_hash,
                 source_markdown_hash,source_markdown_renderer_version,
                 case when source_markdown_hash is null then 'UNAVAILABLE_LEGACY'
                      else 'AVAILABLE' end as source_markdown_status,
                 created_at
            from source_artifacts
           where source_id=$1
           order by created_at desc
           limit 20
          `,
      [input.sourceId],
    ),
    db.pool.query<Row>(
      `
          select id,locator,content_hash,excerpt,review_status,created_at
            from evidence
           where source_id=$1 and space_id=$2 and vault_id=$3
           order by created_at desc
           limit 50
          `,
      [input.sourceId, input.spaceId, input.vaultId],
    ),
    db.pool.query<Row>(
      `
          select id,external_id,path,title,type,lifecycle,trust_tier,current_revision,
                 refresh_status,updated_at
            from knowledge_documents
           where space_id=$2 and vault_id=$3
             and (
               frontmatter->>'source_id'=$1
               or frontmatter->>'source_sha256'=$4
             )
           order by updated_at desc
           limit 100
          `,
      [input.sourceId, input.spaceId, input.vaultId, input.sha256],
    ),
    db.pool.query<Row>(
      `
          select r.id,r.status,r.base_commit,r.head_commit,r.merged_commit,
                 r.impact_manifest,r.validation_report,r.created_at,r.updated_at
            from reviews r
           where r.space_id=$2 and r.vault_id=$3
             and (
               r.impact_manifest->>'sourceId'=$1
               or exists (
                 select 1 from ingest_jobs j
                  where j.id::text=r.impact_manifest->>'jobId'
                    and j.space_id=$2 and j.vault_id=$3
                    and j.stage_outputs->>'sourceId'=$1
               )
             )
           order by r.created_at desc
           limit 50
          `,
      [input.sourceId, input.spaceId, input.vaultId],
    ),
  ]);
  return {
    artifacts: artifacts.rows,
    evidence: evidence.rows,
    descendants: descendants.rows,
    reviews: reviews.rows,
  };
}

/** An ingest job of the authorized vaults, for the operator job view. */
export async function readOperatorJob(
  db: Postgres,
  input: { jobId: string } & OperatorScope,
): Promise<Row | undefined> {
  const job = await db.pool.query<Row>(
    `
        select id,space_id,vault_id,state,result,error,attempts,max_attempts,
               stage_outputs,lease_owner,lease_expires_at,heartbeat_at,cancelled_at,
               next_attempt_at,created_at,updated_at
          from ingest_jobs
         where id=$1 and space_id=any($2::uuid[]) and vault_id=any($3::uuid[])
        `,
    [input.jobId, input.spaces, input.vaultIds],
  );
  return job.rows[0];
}

/** An ingest job's events and its outbox events with their deliveries. */
export async function readOperatorJobEvents(
  db: Postgres,
  input: { jobId: string; spaceId: unknown; vaultId: unknown },
): Promise<{ events: Row[]; outbox: Row[] }> {
  const [events, outbox] = await Promise.all([
    db.pool.query<Row>(
      `
          select id,state,event_type,payload,created_at
            from ingest_job_events
           where job_id=$1
           order by id
          `,
      [input.jobId],
    ),
    db.pool.query<Row>(
      `
          select e.event_id,e.event_type,e.resource_id,e.correlation_id,e.causation_id,
                 e.occurred_at,e.payload,
                 coalesce(
                   jsonb_agg(
                     jsonb_build_object(
                       'consumer',d.consumer_name,
                       'status',d.status,
                       'attempts',d.attempts,
                       'nextAttemptAt',d.next_attempt_at,
                       'leaseExpiresAt',d.lease_expires_at,
                       'heartbeatAt',d.heartbeat_at,
                       'lastError',d.last_error,
                       'completedAt',d.completed_at
                     ) order by d.consumer_name
                   ) filter (where d.consumer_name is not null),
                   '[]'::jsonb
                 ) deliveries
            from event_outbox e
            left join event_deliveries d on d.event_id=e.event_id
           where e.space_id=$2 and e.vault_id=$3
             and (e.resource_id=$1 or e.correlation_id=$1)
           group by e.event_id
           order by e.occurred_at,e.event_id
           limit 100
          `,
      [input.jobId, input.spaceId, input.vaultId],
    ),
  ]);
  return { events: events.rows, outbox: outbox.rows };
}

/** Index, outbox, stuck job, assurance and connector health of a scope. */
export interface OperatorHealthRecords {
  indexes: Row[];
  outbox: Row[];
  stuck: Row[];
  assuranceRuns: Row[];
  assuranceFindings: Row[];
  connectorStates: Row[];
}

/** Reads the health records of the authorized vaults concurrently. */
export async function readOperatorHealthRecords(
  db: Postgres,
  scope: OperatorScope,
): Promise<OperatorHealthRecords> {
  const [
    indexes,
    outbox,
    stuck,
    assuranceRuns,
    assuranceFindings,
    connectorStates,
  ] = await Promise.all([
    db.pool.query<Row>(
      `
            select vault_id,corpus_revision,lexical_revision,vector_revision,
                   graph_revision,context_pack_revision,status,warnings,
                   retrieval_configuration_version
              from vault_index_revisions
             where space_id=any($1::uuid[]) and vault_id=any($2::uuid[])
             order by vault_id
            `,
      [scope.spaces, scope.vaultIds],
    ),
    db.pool.query<Row>(
      `
            select d.status,count(*)::int count
              from event_deliveries d
              join event_outbox e on e.event_id=d.event_id
             where e.space_id=any($1::uuid[]) and e.vault_id=any($2::uuid[])
             group by d.status
             order by d.status
            `,
      [scope.spaces, scope.vaultIds],
    ),
    db.pool.query<Row>(
      `
            select id,vault_id,state,attempts,max_attempts,lease_owner,
                   lease_expires_at,heartbeat_at,next_attempt_at,updated_at,error
              from ingest_jobs
             where space_id=any($1::uuid[]) and vault_id=any($2::uuid[])
               and state not in ('COMPLETED','CANCELLED','NO_MATERIAL')
               and (
                 (lease_expires_at is not null and lease_expires_at < now())
                 or updated_at < now()-interval '15 minutes'
               )
             order by updated_at
             limit 50
            `,
      [scope.spaces, scope.vaultIds],
    ),
    db.pool.query<Row>(
      `
            select id,space_id,vault_id,trigger,detectors,status,cursor,
                   attempts,max_attempts,next_attempt_at,completed_at,
                   result_summary,created_at,updated_at
              from assurance_runs
             where space_id=any($1::uuid[]) and vault_id=any($2::uuid[])
             order by created_at desc
             limit 50
            `,
      [scope.spaces, scope.vaultIds],
    ),
    db.pool.query<Row>(
      `
            select id,run_id,space_id,vault_id,detector,detector_version,
                   severity,category,scope_id,target_ids,
                   evidence_refs evidence_ids,support_set_ids,code,summary,
                   status,proposed_action,revision_set,first_seen_at,last_seen_at
              from assurance_findings
             where space_id=any($1::uuid[]) and vault_id=any($2::uuid[])
               and status='OPEN'
             order by
               case severity
                 when 'CRITICAL' then 1
                 when 'HIGH' then 2
                 when 'MEDIUM' then 3
                 when 'LOW' then 4
                 else 5
               end,
               last_seen_at desc
             limit 100
            `,
      [scope.spaces, scope.vaultIds],
    ),
    db.pool.query<Row>(
      `
            select r.id,r.space_id,r.vault_id,r.connector_key,r.source_system,
                   r.state,r.descriptor,r.last_event_at,r.connector_mode,
                   c.applied_sequence,c.updated_at checkpoint_updated_at,
                   c.provider_checkpoint_kind,c.provider_checkpoint_value,
                   c.provider_health,c.provider_last_success_at,
                   c.provider_last_error_code,
                   case
                     when r.state<>'ACTIVE' then 'DISABLED'
                     when r.descriptor#>>'{incremental,webhook}'='true'
                       then 'ENABLED'
                     else 'NOT_CONFIGURED'
                   end webhook_status,
                   (
                     select count(*)::int
                       from source_connector_events e
                      where e.connector_id=r.id and e.status='PENDING'
                   ) pending_events,
                   (
                     select count(*)::int
                       from source_connector_events e
                      where e.connector_id=r.id and e.status='PENDING'
                        and e.sequence>c.applied_sequence+1
                   ) gap_events,
                   (
                     select count(*)::int
                       from source_connector_events e
                      where e.connector_id=r.id and e.status='PENDING'
                        and e.sequence=c.applied_sequence+1
                        and e.next_attempt_at>now()
                   ) retry_events,
                   (
                     select count(*)::int
                       from source_connector_events e
                      where e.connector_id=r.id and e.status='REJECTED'
                   ) rejected_events,
                   (
                     select coalesce(sum(e.apply_attempts),0)::int
                       from source_connector_events e
                      where e.connector_id=r.id
                   ) total_apply_attempts,
                   (
                     select e.error_code
                       from source_connector_events e
                      where e.connector_id=r.id and e.error_code is not null
                      order by e.last_error_at desc nulls last,e.received_at desc
                      limit 1
                   ) last_error_code,
                   (
                     select count(*)::int
                       from source_connector_objects o
                      where o.connector_id=r.id and o.lifecycle='ACTIVE'
                   ) active_objects,
                   (
                     select count(*)::int
                       from source_connector_objects o
                      where o.connector_id=r.id and o.lifecycle='ACTIVE'
                        and o.permission_uncertain
                   ) uncertain_acl_objects,
                   (
                     select count(*)::int
                       from source_connector_objects o
                      where o.connector_id=r.id
                        and o.lifecycle='DELETED_TOMBSTONE'
                   ) tombstones,
                   (
                     select count(*)::int
                       from source_connector_objects o
                      where o.connector_id=r.id
                        and o.lifecycle='WITHHELD'
                   ) withheld_objects
              from source_connector_registrations r
              join source_connector_checkpoints c on c.connector_id=r.id
             where r.space_id=any($1::uuid[]) and r.vault_id=any($2::uuid[])
             order by r.updated_at desc,r.id
             limit 100
            `,
      [scope.spaces, scope.vaultIds],
    ),
  ]);
  return {
    indexes: indexes.rows,
    outbox: outbox.rows,
    stuck: stuck.rows,
    assuranceRuns: assuranceRuns.rows,
    assuranceFindings: assuranceFindings.rows,
    connectorStates: connectorStates.rows,
  };
}

/**
 * Stores the configured bootstrap token's hash and explicit scopes for the
 * local administrator. Re-provisioning the same token restores it: revocation
 * and expiry are cleared and the scopes replaced. The plaintext token is never
 * stored.
 */
export async function provisionConfiguredApiToken(
  db: Postgres,
  input: { tokenHash: string; scopes: unknown },
): Promise<void> {
  await db.pool.query(
    `insert into api_tokens(user_id,token_hash,label,scopes)
     values('00000000-0000-0000-0000-000000000002',$1,'configured local token',$2::jsonb)
     on conflict(token_hash) do update set revoked_at=null,expires_at=null,scopes=excluded.scopes`,
    [input.tokenHash, JSON.stringify(input.scopes)],
  );
}
