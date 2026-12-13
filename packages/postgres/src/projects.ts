import type { Postgres } from "./index.js";
import type { PostgresQueryable } from "./transactions.js";

/** Every project of the given spaces and vaults, newest first. */
export async function listProjects(
  db: Postgres,
  input: { spaceIds: readonly string[]; vaultIds: readonly string[] },
): Promise<Record<string, unknown>[]> {
  const result = await db.pool.query<Record<string, unknown>>(
    "select * from projects where space_id=any($1::uuid[]) and vault_id=any($2::uuid[]) order by created_at desc",
    [input.spaceIds, input.vaultIds],
  );
  return result.rows;
}

/** Creates or rescans a vault project; returns the stored row. */
export async function upsertProject(
  client: PostgresQueryable,
  input: {
    spaceId: string;
    vaultId: string;
    slug: string;
    rootPath: string;
    metadataJson: string;
  },
): Promise<Record<string, unknown> | undefined> {
  const result = await client.query<Record<string, unknown>>(
    `
          insert into projects(space_id,vault_id,slug,root_path,metadata)
          values($1,$2,$3,$4,$5::jsonb)
          on conflict(vault_id,slug) where vault_id is not null do update
            set root_path=excluded.root_path,metadata=excluded.metadata
          returning *
          `,
    [
      input.spaceId,
      input.vaultId,
      input.slug,
      input.rootPath,
      input.metadataJson,
    ],
  );
  return result.rows[0];
}

/** Creates or refreshes the project-evidence document of a project scan. */
export async function upsertProjectEvidenceDocument(
  client: PostgresQueryable,
  input: {
    spaceId: string;
    vaultId: string;
    path: string;
    externalId: string;
    title: string;
    revision: string;
    body: string;
    frontmatterJson: string;
    aliases: readonly string[];
    contentHash: string;
    tokenEstimate: number;
  },
): Promise<void> {
  await client.query(
    `
          insert into knowledge_documents(
            space_id,vault_id,path,external_id,title,type,lifecycle,trust_tier,current_revision,
            body_cache,frontmatter,aliases,layer,content_hash,token_estimate,raw_links
          ) values($1,$2,$3,$4,$5,'project-evidence','ACTIVE','MACHINE_SUPPORTED',$6,
                   $7,$8::jsonb,$9,'project',$10,$11,'[]'::jsonb)
          on conflict(vault_id,path) where vault_id is not null do update set
            external_id=excluded.external_id,title=excluded.title,current_revision=excluded.current_revision,
            body_cache=excluded.body_cache,frontmatter=excluded.frontmatter,aliases=excluded.aliases,
            content_hash=excluded.content_hash,token_estimate=excluded.token_estimate,
            lifecycle='ACTIVE',trust_tier='MACHINE_SUPPORTED',refresh_status='CURRENT',updated_at=now()
          `,
    [
      input.spaceId,
      input.vaultId,
      input.path,
      input.externalId,
      input.title,
      input.revision,
      input.body,
      input.frontmatterJson,
      input.aliases,
      input.contentHash,
      input.tokenEstimate,
    ],
  );
}

/** The root path and metadata of a vault project, by slug. */
export async function readProjectRootAndMetadata(
  db: Postgres,
  input: { spaceId: string; vaultId: string; slug: string },
): Promise<
  { root_path: string; metadata: Record<string, unknown> } | undefined
> {
  const result = await db.pool.query<{
    root_path: string;
    metadata: Record<string, unknown>;
  }>(
    `select root_path,metadata
       from projects
      where space_id=$1 and vault_id=$2 and slug=$3
      limit 1`,
    [input.spaceId, input.vaultId, input.slug],
  );
  return result.rows[0];
}

/** The metadata of a vault project, by slug. */
export async function readProjectMetadata(
  db: Postgres,
  input: { spaceId: string; vaultId: string; slug: string },
): Promise<Record<string, unknown> | undefined> {
  const result = await db.pool.query<{ metadata: Record<string, unknown> }>(
    `select metadata
       from projects
      where space_id=$1 and vault_id=$2 and slug=$3
      limit 1`,
    [input.spaceId, input.vaultId, input.slug],
  );
  return result.rows[0]?.metadata;
}

/** Whether a project with this id belongs to the vault. */
export async function vaultProjectExists(
  db: Postgres,
  input: { projectId: string; spaceId: string; vaultId: string },
): Promise<boolean> {
  const project = await db.pool.query(
    `select id from projects
             where id=$1 and space_id=$2 and vault_id=$3`,
    [input.projectId, input.spaceId, input.vaultId],
  );
  return Boolean(project.rowCount);
}
