/**
 * Storage of a knowledge base's themes and their reports. Rows are
 * DERIVED_INDEX: rebuilt from the entity graph, never evidence, never cited.
 */
import type { Postgres } from "./index.js";
import { documentScreenings } from "./source-screening.js";

export interface StoredThemeStatement {
  text: string;
  support: Array<{ documentId: string; unitKey: string; bodySha256: string }>;
}

export interface EntityThemeRow {
  themeKey: string;
  level: "BROAD" | "SUB";
  parentKey: string | null;
  entityKeys: string[];
}

/** Vaults whose entity graph is current but whose themes are not. */
export async function vaultsNeedingThemes(
  db: Postgres,
  limit: number,
): Promise<Array<{ spaceId: string; vaultId: string; graphRevision: string }>> {
  const result = await db.pool.query<{
    space_id: string;
    vault_id: string;
    graph_revision: string;
  }>(
    `select g.space_id,g.vault_id,g.graph_revision
       from knowledge_entity_graph_builds g
       join vault_index_revisions i
         on i.vault_id=g.vault_id and i.space_id=g.space_id
        and i.graph_revision=g.graph_revision
       join vaults v on v.id=g.vault_id and v.enabled
       left join knowledge_theme_builds t on t.vault_id=g.vault_id
      where t.graph_revision is distinct from g.graph_revision
      order by g.built_at,g.vault_id
      limit $1`,
    [limit],
  );
  return result.rows.map((row) => ({
    spaceId: row.space_id,
    vaultId: row.vault_id,
    graphRevision: row.graph_revision,
  }));
}

/** The entities and facts of one vault's graph at a revision. */
export async function readEntityGraphForThemes(
  db: Postgres,
  input: { vaultId: string; graphRevision: string },
): Promise<{
  entities: Array<{ key: string; displayName: string; mentionCount: number }>;
  facts: Array<{
    subjectKey: string;
    relation: string;
    objectKey: string;
    documentId: string;
  }>;
}> {
  const values = [input.vaultId, input.graphRevision];
  const entities = await db.pool.query<{
    entity_key: string;
    display_name: string;
    mention_count: number;
  }>(
    `select entity_key,display_name,mention_count from knowledge_entities
      where vault_id=$1 and graph_revision=$2 order by entity_key`,
    values,
  );
  const facts = await db.pool.query<{
    subject_key: string;
    relation: string;
    object_key: string;
    document_id: string;
  }>(
    `select s.entity_key subject_key,f.relation,o.entity_key object_key,
            f.document_id
       from knowledge_entity_facts f
       join knowledge_entities s on s.id=f.subject_entity_id
       join knowledge_entities o on o.id=f.object_entity_id
      where f.vault_id=$1 and f.graph_revision=$2
      order by s.entity_key,o.entity_key,f.relation,f.document_id`,
    values,
  );
  return {
    entities: entities.rows.map((row) => ({
      key: row.entity_key,
      displayName: row.display_name,
      mentionCount: row.mention_count,
    })),
    facts: facts.rows.map((row) => ({
      subjectKey: row.subject_key,
      relation: row.relation,
      objectKey: row.object_key,
      documentId: row.document_id,
    })),
  };
}

/**
 * Replaces a vault's themes, unless its entity graph moved on meanwhile.
 * Returns whether they were written.
 */
export async function replaceEntityThemes(
  db: Postgres,
  input: {
    spaceId: string;
    vaultId: string;
    graphRevision: string;
    themes: readonly EntityThemeRow[];
  },
): Promise<boolean> {
  const client = await db.pool.connect();
  try {
    await client.query("begin");
    const current = await client.query(
      `select 1 from knowledge_entity_graph_builds
        where vault_id=$1 and graph_revision=$2 for update`,
      [input.vaultId, input.graphRevision],
    );
    if (!current.rowCount) {
      await client.query("rollback");
      return false;
    }
    await client.query(
      "delete from knowledge_entity_themes where vault_id=$1",
      [input.vaultId],
    );
    await client.query(
      `insert into knowledge_entity_themes(
         vault_id,space_id,graph_revision,theme_key,level,parent_key,ordinal,
         entity_keys
       )
       select $1,$2,$3,t.theme_key,t.level,t.parent_key,t.ordinal,
              array(select jsonb_array_elements_text(t.entity_keys))
         from jsonb_to_recordset($4::jsonb) as t(
           theme_key text,level text,parent_key text,ordinal int,
           entity_keys jsonb
         )`,
      [
        input.vaultId,
        input.spaceId,
        input.graphRevision,
        JSON.stringify(
          input.themes.map((theme, ordinal) => ({
            theme_key: theme.themeKey,
            level: theme.level,
            parent_key: theme.parentKey,
            ordinal,
            entity_keys: theme.entityKeys,
          })),
        ),
      ],
    );
    await client.query(
      `insert into knowledge_theme_builds(
         vault_id,space_id,graph_revision,theme_count
       ) values($1,$2,$3,$4)
       on conflict (vault_id) do update set
         space_id=excluded.space_id,graph_revision=excluded.graph_revision,
         theme_count=excluded.theme_count,detected_at=now()`,
      [input.vaultId, input.spaceId, input.graphRevision, input.themes.length],
    );
    await client.query("commit");
    return true;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

/** Vaults of a space that turned overview answers on. */
export async function overviewVaults(
  db: Postgres,
  spaceId: string,
): Promise<string[]> {
  const result = await db.pool.query<{ id: string }>(
    `select v.id from vaults v
       join knowledge_theme_builds t on t.vault_id=v.id
       join vault_index_revisions i
         on i.vault_id=v.id and i.graph_revision=t.graph_revision
      where v.space_id=$1 and v.enabled
        and v.retrieval_config->'settings'->'overview'->>'enabled'='true'
      order by v.id`,
    [spaceId],
  );
  return result.rows.map((row) => row.id);
}

/** One writer per vault; an expired lease is taken over. */
export async function leaseThemeReports(
  db: Postgres,
  input: { vaultId: string; owner: string; seconds: number },
): Promise<boolean> {
  const result = await db.pool.query(
    `update knowledge_theme_builds
        set lease_owner=$2,lease_expires_at=now()+make_interval(secs=>$3)
      where vault_id=$1
        and (lease_expires_at is null or lease_expires_at<now()
             or lease_owner=$2)`,
    [input.vaultId, input.owner, input.seconds],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function releaseThemeReports(
  db: Postgres,
  input: { vaultId: string; owner: string },
): Promise<void> {
  await db.pool.query(
    `update knowledge_theme_builds set lease_owner=null,lease_expires_at=null
      where vault_id=$1 and lease_owner=$2`,
    [input.vaultId, input.owner],
  );
}

export interface ThemeMaterial extends EntityThemeRow {
  contentHash: string | null;
  entityNames: string[];
  facts: Array<{ statement: string; passage: number }>;
  passages: Array<{
    documentId: string;
    unitKey: string;
    bodySha256: string;
    title: string;
    body: string;
  }>;
}

/** The vault's themes in order, without their material. */
export async function readEntityThemes(
  db: Postgres,
  vaultId: string,
): Promise<Array<EntityThemeRow & { contentHash: string | null }>> {
  const result = await db.pool.query<{
    theme_key: string;
    level: "BROAD" | "SUB";
    parent_key: string | null;
    entity_keys: string[];
    content_hash: string | null;
  }>(
    `select theme_key,level,parent_key,entity_keys,content_hash
       from knowledge_entity_themes where vault_id=$1 order by ordinal`,
    [vaultId],
  );
  return result.rows.map((row) => ({
    themeKey: row.theme_key,
    level: row.level,
    parentKey: row.parent_key,
    entityKeys: row.entity_keys,
    contentHash: row.content_hash,
  }));
}

/**
 * What a theme's report is written from: the facts between its members and,
 * for each, the passage of the stating document that names most of its ends.
 * Documents the source screening flagged never reach the model. Passages are
 * spread over documents before a document gives a second one.
 */
export async function readThemeMaterial(
  db: Postgres,
  theme: EntityThemeRow & { contentHash: string | null; vaultId: string },
  limits: { facts: number; passages: number; entities: number },
): Promise<ThemeMaterial> {
  const result = await db.pool.query<{
    statement: string;
    document_id: string;
    unit_key: string;
    body: string;
    body_sha256: string;
    title: string;
  }>(
    `select f.statement,f.document_id,u.unit_key,u.body,
            encode(sha256(convert_to(u.body,'UTF8')),'hex') body_sha256,
            d.title
       from knowledge_entity_facts f
       join vault_index_revisions i
         on i.vault_id=f.vault_id and i.graph_revision=f.graph_revision
       join knowledge_entities s on s.id=f.subject_entity_id
       join knowledge_entities o on o.id=f.object_entity_id
       join knowledge_documents d on d.id=f.document_id
        and d.lifecycle='ACTIVE'
        and d.refresh_status not in ('STALE_BLOCKED','INVALID')
       join lateral (
         select unit.unit_key,unit.body
           from knowledge_entity_mentions m
           join knowledge_units unit
             on unit.id=m.unit_id and unit.corpus_revision=i.lexical_revision
            and unit.document_id=f.document_id
          where m.document_id=f.document_id
            and m.entity_id in (f.subject_entity_id,f.object_entity_id)
          group by unit.id,unit.unit_key,unit.body,unit.structural_order
          order by count(*) desc,unit.structural_order,unit.unit_key
          limit 1
       ) u on true
      where f.vault_id=$1
        and s.entity_key=any($2::text[]) and o.entity_key=any($2::text[])
      order by f.statement,f.document_id`,
    [theme.vaultId, theme.entityKeys],
  );
  const screenings = await documentScreenings(db, [
    ...new Set(result.rows.map((row) => row.document_id)),
  ]);
  const rows = result.rows.filter(
    (row) => screenings.get(row.document_id)?.outcome !== "FLAGGED",
  );
  const names = await db.pool.query<{ display_name: string }>(
    `select e.display_name from knowledge_entities e
      where e.vault_id=$1 and e.entity_key=any($2::text[])
      order by array_position($2::text[],e.entity_key)
      limit $3`,
    [theme.vaultId, theme.entityKeys, limits.entities],
  );
  // Distinct passages, one per document in turn.
  const byDocument = new Map<string, ThemeMaterial["passages"]>();
  for (const row of rows) {
    const list = byDocument.get(row.document_id) ?? [];
    if (!list.some((passage) => passage.unitKey === row.unit_key))
      list.push({
        documentId: row.document_id,
        unitKey: row.unit_key,
        bodySha256: row.body_sha256,
        title: row.title,
        body: row.body,
      });
    byDocument.set(row.document_id, list);
  }
  const passages: ThemeMaterial["passages"] = [];
  for (let turn = 0; passages.length < limits.passages; turn += 1) {
    const next = [...byDocument.values()].flatMap((list) => {
      const passage = list[turn];
      return passage ? [passage] : [];
    });
    if (next.length === 0) break;
    passages.push(...next.slice(0, limits.passages - passages.length));
  }
  const position = new Map(
    passages.map((passage, index) => [
      `${passage.documentId}\0${passage.unitKey}`,
      index,
    ]),
  );
  const facts = new Map<string, number>();
  for (const row of rows) {
    const passage = position.get(`${row.document_id}\0${row.unit_key}`);
    if (passage !== undefined && !facts.has(row.statement))
      facts.set(row.statement, passage);
  }
  return {
    themeKey: theme.themeKey,
    level: theme.level,
    parentKey: theme.parentKey,
    entityKeys: theme.entityKeys,
    contentHash: theme.contentHash,
    entityNames: names.rows.map((row) => row.display_name),
    facts: [...facts]
      .slice(0, limits.facts)
      .map(([statement, passage]) => ({ statement, passage })),
    passages,
  };
}

export async function setThemeContentHash(
  db: Postgres,
  input: { vaultId: string; themeKey: string; contentHash: string | null },
): Promise<void> {
  await db.pool.query(
    `update knowledge_entity_themes set content_hash=$3
      where vault_id=$1 and theme_key=$2
        and content_hash is distinct from $3`,
    [input.vaultId, input.themeKey, input.contentHash],
  );
}

export type ThemeReportStatus = "READY" | "EMPTY" | "FAILED" | "WITHHELD";

/** Reports by the hash of what they were written from. */
export async function readThemeReportStates(
  db: Postgres,
  vaultId: string,
  contentHashes: readonly string[],
): Promise<
  Map<
    string,
    { status: ThemeReportStatus; attempts: number; retryDue: boolean }
  >
> {
  const result = await db.pool.query<{
    content_hash: string;
    status: ThemeReportStatus;
    attempts: number;
    retry_due: boolean;
  }>(
    `select content_hash,status,attempts,
            written_at<now()-interval '1 hour' retry_due
       from knowledge_theme_reports
      where vault_id=$1 and content_hash=any($2::text[])`,
    [vaultId, contentHashes],
  );
  return new Map(
    result.rows.map((row) => [
      row.content_hash,
      {
        status: row.status,
        attempts: row.attempts,
        retryDue: row.retry_due,
      },
    ]),
  );
}

export async function recordThemeReport(
  db: Postgres,
  input: {
    vaultId: string;
    spaceId: string;
    contentHash: string;
    status: ThemeReportStatus;
    model: string;
    promptVersion: string;
    title: string | null;
    statements: readonly StoredThemeStatement[];
    errorCode: string | null;
  },
): Promise<void> {
  await db.pool.query(
    `insert into knowledge_theme_reports(
       vault_id,space_id,content_hash,status,title,statements,model,
       prompt_version,error_code
     ) values($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9)
     on conflict (vault_id,content_hash) do update set
       status=excluded.status,title=excluded.title,
       statements=excluded.statements,model=excluded.model,
       prompt_version=excluded.prompt_version,error_code=excluded.error_code,
       attempts=knowledge_theme_reports.attempts+1,written_at=now()`,
    [
      input.vaultId,
      input.spaceId,
      input.contentHash,
      input.status,
      input.title,
      JSON.stringify(input.statements),
      input.model,
      input.promptVersion,
      input.errorCode,
    ],
  );
}

export type OverviewThemeState =
  | { status: "READY"; graphRevision: string }
  | { status: "NOT_BUILT" | "STALE" };

/**
 * Whether a vault's themes describe its current entity graph: detected from
 * the graph revision the vault's index serves now.
 */
export async function readOverviewThemeState(
  db: Postgres,
  vaultId: string,
): Promise<OverviewThemeState> {
  const result = await db.pool.query<{
    theme_revision: string | null;
    entity_revision: string | null;
    index_revision: string | null;
  }>(
    `select t.graph_revision theme_revision,g.graph_revision entity_revision,
            i.graph_revision index_revision
       from vaults v
       left join knowledge_theme_builds t on t.vault_id=v.id
       left join knowledge_entity_graph_builds g on g.vault_id=v.id
       left join vault_index_revisions i on i.vault_id=v.id
      where v.id=$1
      limit 1`,
    [vaultId],
  );
  const row = result.rows[0];
  if (!row?.theme_revision || !row.entity_revision)
    return { status: "NOT_BUILT" };
  return row.theme_revision === row.entity_revision &&
    row.entity_revision === row.index_revision
    ? { status: "READY", graphRevision: row.theme_revision }
    : { status: "STALE" };
}

export interface OverviewThemeReport {
  themeKey: string;
  level: "BROAD" | "SUB";
  parentKey: string | null;
  title: string;
  statements: StoredThemeStatement[];
}

/** Report counts of a vault's current themes, for its settings page. */
export async function readThemeReportProgress(
  db: Postgres,
  vaultId: string,
): Promise<{
  themes: number;
  ready: number;
  empty: number;
  failed: number;
  withheld: number;
  pending: number;
  detectedAt: string | null;
}> {
  const result = await db.pool.query<{
    themes: number;
    ready: number;
    empty: number;
    failed: number;
    withheld: number;
    pending: number;
    detected_at: Date | null;
  }>(
    `select count(t.theme_key)::int themes,
            count(*) filter(where r.status='READY')::int ready,
            count(*) filter(where r.status='EMPTY')::int empty,
            count(*) filter(where r.status='FAILED')::int failed,
            count(*) filter(where r.status='WITHHELD')::int withheld,
            count(*) filter(
              where t.theme_key is not null and r.status is null
            )::int pending,
            max(b.detected_at) detected_at
       from knowledge_theme_builds b
       left join knowledge_entity_themes t on t.vault_id=b.vault_id
       left join knowledge_theme_reports r
         on r.vault_id=t.vault_id and r.content_hash=t.content_hash
      where b.vault_id=$1`,
    [vaultId],
  );
  const row = result.rows[0];
  return {
    themes: row?.themes ?? 0,
    ready: row?.ready ?? 0,
    empty: row?.empty ?? 0,
    failed: row?.failed ?? 0,
    withheld: row?.withheld ?? 0,
    pending: row?.pending ?? 0,
    detectedAt: row?.detected_at ? row.detected_at.toISOString() : null,
  };
}

/** The current themes of a vault that have a written report, broad first. */
export async function readOverviewThemeReports(
  db: Postgres,
  vaultId: string,
  graphRevision: string,
): Promise<OverviewThemeReport[]> {
  const result = await db.pool.query<{
    theme_key: string;
    level: "BROAD" | "SUB";
    parent_key: string | null;
    title: string;
    statements: StoredThemeStatement[];
  }>(
    `select t.theme_key,t.level,t.parent_key,r.title,r.statements
       from knowledge_entity_themes t
       join knowledge_theme_reports r
         on r.vault_id=t.vault_id and r.content_hash=t.content_hash
      where t.vault_id=$1 and t.graph_revision=$2 and r.status='READY'
      order by t.level,t.ordinal`,
    [vaultId, graphRevision],
  );
  return result.rows.map((row) => ({
    themeKey: row.theme_key,
    level: row.level,
    parentKey: row.parent_key,
    title: row.title,
    statements: row.statements,
  }));
}

export interface ThemeSupportUnit {
  documentId: string;
  vaultId: string;
  unitKey: string;
  unitId: string;
  bodySha256: string;
  body: string;
  path: string;
  lifecycle: string;
  trustTier: string;
  rawResource: boolean;
  documentRevision: string;
}

/**
 * The passages a report names, as the vault's current lexical index holds
 * them. A passage that changed or left the index is absent from the result.
 */
export async function readThemeSupportUnits(
  db: Postgres,
  vaultId: string,
  supports: ReadonlyArray<{ documentId: string; unitKey: string }>,
): Promise<Map<string, ThemeSupportUnit>> {
  if (supports.length === 0) return new Map();
  const result = await db.pool.query<{
    document_id: string;
    vault_id: string;
    unit_key: string;
    unit_id: string;
    body_sha256: string;
    body: string;
    path: string;
    lifecycle: string;
    trust_tier: string;
    raw_resource: boolean;
    current_revision: string;
  }>(
    `select u.document_id,u.vault_id,u.unit_key,u.id unit_id,
            encode(sha256(convert_to(u.body,'UTF8')),'hex') body_sha256,
            u.body,d.path,d.lifecycle,d.trust_tier,
            (d.layer='resource' or d.type='raw-resource') raw_resource,
            d.current_revision
       from jsonb_to_recordset($2::jsonb) as s(document_id uuid,unit_key text)
       join vault_index_revisions i on i.vault_id=$1
       join knowledge_units u
         on u.vault_id=$1 and u.document_id=s.document_id
        and u.unit_key=s.unit_key and u.corpus_revision=i.lexical_revision
       join knowledge_documents d on d.id=u.document_id and d.vault_id=$1`,
    [
      vaultId,
      JSON.stringify(
        supports.map((support) => ({
          document_id: support.documentId,
          unit_key: support.unitKey,
        })),
      ),
    ],
  );
  return new Map(
    result.rows.map((row) => [
      `${row.document_id}\0${row.unit_key}`,
      {
        documentId: row.document_id,
        vaultId: row.vault_id,
        unitKey: row.unit_key,
        unitId: row.unit_id,
        bodySha256: row.body_sha256,
        body: row.body,
        path: row.path,
        lifecycle: row.lifecycle,
        trustTier: row.trust_tier,
        rawResource: row.raw_resource,
        documentRevision: row.current_revision,
      },
    ]),
  );
}
