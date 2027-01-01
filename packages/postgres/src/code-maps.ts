import type { Postgres } from "./index.js";
import { PostgresFederatedGraphStore } from "./federated-graph.js";
import { appendOutboxEvent } from "./outbox.js";
import { withPostgresTransaction } from "./transactions.js";

/** Enough to say what changed lately without keeping every push for ever. */
const MAPS_KEPT = 10;

export interface CodeMapRecord {
  id: string;
  commit: string;
  dirty: boolean;
  files: number;
  symbols: number;
  madeAt: Date;
}

export interface MappedProject {
  id: string;
  slug: string;
  spaceId: string;
  vaultId: string;
  /** Where people open it; null when it was mapped without a remote. */
  repositoryUrl: string | null;
  /** Where its tickets go, when someone has said it. */
  tickets: { connectorId: string; target: string } | null;
  map: CodeMapRecord | null;
  /** The repository has a commit that the map does not have yet. */
  behind: boolean;
  /** When somebody asked for the map to be brought up to date. */
  askedAt: string | null;
}

/**
 * Keeps a map as the one in use and asks for the code graph to follow it.
 * Sending the one already in use again adds nothing.
 */
export async function saveCodeMap(
  db: Postgres,
  input: {
    spaceId: string;
    vaultId: string;
    slug: string;
    commit: string;
    dirty: boolean;
    contentHash: string;
    content: Buffer;
    files: number;
    symbols: number;
    principalId: string | null;
    repositoryUrl: string | null;
    /** How the code graph names this project. */
    graph: {
      repository: string;
      scopeId: string;
      authorizationPathPrefix: string;
    };
  },
): Promise<{ projectId: string; mapId: string; created: boolean }> {
  return withPostgresTransaction(db, async (client) => {
    const project = await client.query<{ id: string }>(
      `insert into projects(space_id,vault_id,slug,metadata)
       values($1,$2,$3,'{}'::jsonb)
       on conflict(vault_id,slug) where vault_id is not null
         do update set slug=excluded.slug,
                       metadata=projects.metadata-'removedAt'
       returning id`,
      [input.spaceId, input.vaultId, input.slug],
    );
    const projectId = project.rows[0]!.id;
    const before = await client.query<{ id: string; status: string | null }>(
      `select m.id, p.metadata#>>'{codeGraph,status}' as status
         from code_maps m join projects p on p.id=m.project_id
        where m.project_id=$1 order by m.current_since desc limit 1`,
      [projectId],
    );
    const saved = await client.query<{ id: string; created: boolean }>(
      `insert into code_maps(
         project_id,commit_sha,dirty,content_hash,content,files,symbols,made_by
       ) values($1,$2,$3,$4,$5,$6,$7,$8)
       on conflict(project_id,content_hash)
         do update set current_since=clock_timestamp()
       returning id, (xmax = 0) as created`,
      [
        projectId,
        input.commit,
        input.dirty,
        input.contentHash,
        input.content,
        input.files,
        input.symbols,
        input.principalId,
      ],
    );
    await client.query(
      `delete from code_maps
        where project_id=$1 and id not in (
          select id from code_maps where project_id=$1
           order by current_since desc limit $2)`,
      [projectId, MAPS_KEPT],
    );
    const mapId = saved.rows[0]!.id;
    const [current] = before.rows;
    if (
      current?.id !== mapId ||
      !["ACTIVE", "REQUESTED"].includes(current.status ?? "")
    ) {
      await client.query(
        `update projects
            set metadata=$2::jsonb || jsonb_strip_nulls(
                  jsonb_build_object('tickets',metadata->'tickets'))
          where id=$1`,
        [
          projectId,
          JSON.stringify({
            commit: input.commit,
            codeGraph: {
              ...input.graph,
              mapId,
              sourceRevision: input.commit,
              status: "REQUESTED",
            },
          }),
        ],
      );
      await appendOutboxEvent(client, {
        eventType: "CodeGraphRefreshRequested",
        resourceId: projectId,
        spaceId: input.spaceId,
        vaultId: input.vaultId,
        payload: { projectId, mapId, commit: input.commit, ...input.graph },
      });
    }
    await client.query(
      `update projects
          set metadata=(metadata-'askedAt')||jsonb_build_object(
                'repositoryUrl',$2::text,'head',$3::text)
        where id=$1`,
      [projectId, input.repositoryUrl, input.commit],
    );
    return {
      projectId,
      mapId,
      created: saved.rows[0]!.created,
    };
  });
}

/**
 * Notes a repository of a base before anyone brings its map. Null when the
 * base already has one of that name.
 */
export async function addProject(
  db: Postgres,
  input: {
    spaceId: string;
    vaultId: string;
    slug: string;
    repositoryUrl: string;
  },
): Promise<{ id: string } | null> {
  const added = await db.pool.query<{ id: string }>(
    `insert into projects(space_id,vault_id,slug,metadata)
     values($1,$2,$3,jsonb_build_object('repositoryUrl',$4::text))
     on conflict(vault_id,slug) where vault_id is not null do update
       set metadata=excluded.metadata where projects.metadata ? 'removedAt'
     returning id`,
    [input.spaceId, input.vaultId, input.slug, input.repositoryUrl],
  );
  return added.rows[0] ?? null;
}

/** Says where the tickets of a repository go, or that nobody has said it. */
export async function setProjectTickets(
  db: Postgres,
  input: {
    projectId: string;
    tickets: { connectorId: string; target: string } | null;
  },
): Promise<void> {
  await db.pool.query(
    `update projects
        set metadata=(metadata-'tickets') || jsonb_strip_nulls(
              jsonb_build_object('tickets',$2::jsonb))
      where id=$1`,
    [input.projectId, input.tickets && JSON.stringify(input.tickets)],
  );
}

/** Notes the latest commit of a repository, or that its map is wanted. */
export async function noteProjectState(
  db: Postgres,
  input: {
    projectId: string;
    head?: string | undefined;
    asked?: boolean | undefined;
  },
): Promise<void> {
  await db.pool.query(
    `update projects
        set metadata=metadata||jsonb_strip_nulls(jsonb_build_object(
              'head',$2::text,
              'askedAt',case when $3 then to_jsonb(now()) end))
      where id=$1`,
    [input.projectId, input.head ?? null, input.asked ?? false],
  );
}

/** Changes where people open a repository. */
export async function setProjectAddress(
  db: Postgres,
  input: { projectId: string; repositoryUrl: string },
): Promise<void> {
  await db.pool.query(
    `update projects
        set metadata=metadata||jsonb_build_object('repositoryUrl',$2::text)
      where id=$1`,
    [input.projectId, input.repositoryUrl],
  );
}

/**
 * Takes a repository out of its base: its maps and its part of the graph go.
 * Work sessions and reviewed decisions that name it keep naming it, so the
 * row stays, out of sight, while any of them does.
 */
export async function removeProject(
  db: Postgres,
  input: { projectId: string; spaceId: string; scopeId: string },
): Promise<void> {
  await withPostgresTransaction(db, async (client) => {
    await client.query("delete from code_maps where project_id=$1", [
      input.projectId,
    ]);
    await client.query(
      `update federated_graph_projection_revisions
          set lifecycle='RETIRED',freshness='STALE',retired_at=now(),
              updated_at=now()
        where space_id=$1 and graph_domain='CODE' and scope_id=$2
          and lifecycle='ACTIVE'`,
      [input.spaceId, input.scopeId],
    );
    const gone = await client.query(
      `delete from projects p where p.id=$1
          and not exists(select 1 from agent_sessions s where s.project_id=p.id)
          and not exists(select 1 from code_knowledge_links l
                          where l.project_id=p.id)`,
      [input.projectId],
    );
    if (!gone.rowCount)
      await client.query(
        `update projects set metadata=jsonb_build_object('removedAt',now())
          where id=$1`,
        [input.projectId],
      );
  });
  await new PostgresFederatedGraphStore(db).dropRetired(
    "CODE",
    input.spaceId,
    input.scopeId,
  );
}

/** Projects of these vaults with the map each one has in use. */
export async function listMappedProjects(
  db: Postgres,
  vaultIds: readonly string[],
): Promise<MappedProject[]> {
  const result = await db.pool.query<{
    id: string;
    slug: string;
    space_id: string;
    vault_id: string;
    repository_url: string | null;
    tickets: { connectorId: string; target: string } | null;
    map_id: string | null;
    commit_sha: string;
    dirty: boolean;
    files: number;
    symbols: number;
    current_since: Date;
    head: string | null;
    asked_at: string | null;
  }>(
    `select p.id,p.slug,p.space_id,p.vault_id,
            p.metadata->>'repositoryUrl' repository_url,
            p.metadata->'tickets' tickets,m.id map_id,m.commit_sha,
            m.dirty,m.files,m.symbols,m.current_since,
            p.metadata->>'head' head,p.metadata->>'askedAt' asked_at
       from projects p
       left join lateral (
         select id,commit_sha,dirty,files,symbols,current_since
           from code_maps where project_id=p.id
          order by current_since desc limit 1) m on true
      where p.vault_id=any($1::uuid[]) and not p.metadata ? 'removedAt'
      order by m.current_since desc nulls last, p.slug`,
    [vaultIds],
  );
  return result.rows.map((row) => ({
    id: row.id,
    slug: row.slug,
    spaceId: row.space_id,
    vaultId: row.vault_id,
    repositoryUrl: row.repository_url,
    tickets: row.tickets,
    map: row.map_id
      ? {
          id: row.map_id,
          commit: row.commit_sha,
          dirty: row.dirty,
          files: row.files,
          symbols: row.symbols,
          madeAt: row.current_since,
        }
      : null,
    behind: !!row.map_id && !!row.head && row.head !== row.commit_sha,
    askedAt: row.asked_at,
  }));
}

export async function readCodeMapContent(
  db: Postgres,
  mapId: string,
): Promise<Buffer | null> {
  const result = await db.pool.query<{ content: Buffer }>(
    "select content from code_maps where id=$1",
    [mapId],
  );
  return result.rows[0]?.content ?? null;
}

/** The map a project has in use, whole, for whoever builds from it. */
export async function readCurrentCodeMap(
  db: Postgres,
  projectId: string,
): Promise<{
  id: string;
  slug: string;
  spaceId: string;
  vaultId: string;
  contentHash: string;
  currentSince: Date;
  content: Buffer;
} | null> {
  const result = await db.pool.query<{
    id: string;
    slug: string;
    space_id: string;
    vault_id: string;
    content_hash: string;
    current_since: Date;
    content: Buffer;
  }>(
    `select m.id,p.slug,p.space_id,p.vault_id,m.content_hash,m.current_since,
            m.content
       from code_maps m join projects p on p.id=m.project_id
      where m.project_id=$1 order by m.current_since desc limit 1`,
    [projectId],
  );
  const row = result.rows[0];
  return row
    ? {
        id: row.id,
        slug: row.slug,
        spaceId: row.space_id,
        vaultId: row.vault_id,
        contentHash: row.content_hash,
        currentSince: row.current_since,
        content: row.content,
      }
    : null;
}

/** Notes how the code graph of a project stands, while that map is in use. */
export async function recordCodeGraphStatus(
  db: Postgres,
  input: { projectId: string; mapId: string; status: Record<string, unknown> },
): Promise<void> {
  await db.pool.query(
    `update projects set metadata=jsonb_set(metadata,'{codeGraph}',$3::jsonb)
      where id=$1 and metadata#>>'{codeGraph,mapId}'=$2`,
    [input.projectId, input.mapId, JSON.stringify(input.status)],
  );
}

/** Earlier maps of a project, newest first. */
export async function listCodeMaps(
  db: Postgres,
  projectId: string,
): Promise<CodeMapRecord[]> {
  const result = await db.pool.query<{
    id: string;
    commit_sha: string;
    dirty: boolean;
    files: number;
    symbols: number;
    current_since: Date;
  }>(
    `select id,commit_sha,dirty,files,symbols,current_since from code_maps
      where project_id=$1 order by current_since desc`,
    [projectId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    commit: row.commit_sha,
    dirty: row.dirty,
    files: row.files,
    symbols: row.symbols,
    madeAt: row.current_since,
  }));
}

export interface NamingDocument {
  id: string;
  title: string;
  path: string;
  type: string;
  trustTier: string;
  revision: string;
  body: string;
}

/** Approved documents of a vault that name one of these places in code. */
export async function documentsNaming(
  db: Postgres,
  input: { vaultId: string; names: readonly string[]; limit: number },
): Promise<NamingDocument[]> {
  const patterns = input.names.map(
    (name) => `%\`${name.replace(/[\\%_]/gu, "\\$&")}%`,
  );
  const result = await db.pool.query<{
    id: string;
    title: string;
    path: string;
    type: string;
    trust_tier: string;
    current_revision: string;
    body_cache: string;
  }>(
    `select id,title,path,type,trust_tier,current_revision,body_cache
       from knowledge_documents
      where vault_id=$1 and lifecycle='ACTIVE' and body_cache like any($2)
      order by updated_at desc limit $3`,
    [input.vaultId, patterns, input.limit],
  );
  return result.rows.map((row) => ({
    id: row.id,
    title: row.title,
    path: row.path,
    type: row.type,
    trustTier: row.trust_tier,
    revision: row.current_revision,
    body: row.body_cache,
  }));
}

/** An approved document of a vault by its path, as it is now. */
export async function readActiveDocument(
  db: Postgres,
  input: { vaultId: string; path: string },
): Promise<NamingDocument | null> {
  const result = await db.pool.query<{
    id: string;
    title: string;
    type: string;
    trust_tier: string;
    current_revision: string;
    body_cache: string;
  }>(
    `select id,title,type,trust_tier,current_revision,body_cache
       from knowledge_documents
      where vault_id=$1 and path=$2 and lifecycle='ACTIVE'`,
    [input.vaultId, input.path],
  );
  const row = result.rows[0];
  return row
    ? {
        id: row.id,
        title: row.title,
        path: input.path,
        type: row.type,
        trustTier: row.trust_tier,
        revision: row.current_revision,
        body: row.body_cache,
      }
    : null;
}
