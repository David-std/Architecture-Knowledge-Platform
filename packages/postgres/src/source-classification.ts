/**
 * Proposed knowledge kinds of ingested sources (ADR 0005 D3). A proposal is
 * keyed by source revision, classifier and active profile revision, so any
 * change classifies again; a reviewer's decision for the current revision
 * wins over every proposal. Nothing here changes trust, review state,
 * permissions or the original.
 */
import type { Postgres } from "./index.js";

export interface ClassificationLabel {
  kind: string;
  score: number;
}

export interface PendingClassificationSource {
  sourceId: string;
  sourceHash: string;
  spaceId: string;
  vaultId: string;
  title: string;
  markdown: string;
}

/**
 * Sources of the space whose latest extracted text has no proposal from this
 * classifier under the given profile hash of their vault. Failed attempts are
 * retried after an hour.
 */
export async function pendingClassificationSources(
  db: Postgres,
  input: {
    spaceId: string;
    classifierKey: string;
    profileHashByVault: Record<string, string>;
    limit: number;
  },
): Promise<PendingClassificationSource[]> {
  const vaults = Object.keys(input.profileHashByVault);
  if (!vaults.length) return [];
  const result = await db.pool.query<{
    source_id: string;
    sha256: string;
    vault_id: string;
    title: string | null;
    source_markdown: string;
  }>(
    `select s.id source_id,s.sha256,s.vault_id,s.title,a.source_markdown
       from sources s
       join lateral (
         select source_markdown from source_artifacts
          where source_id=s.id and source_markdown is not null
            and length(source_markdown)>0
          order by created_at desc limit 1) a on true
      where s.space_id=$1 and s.vault_id=any($2::uuid[])
        and not exists (
          select 1 from source_classifications c
           where c.source_id=s.id and c.source_hash=s.sha256
             and c.classifier_key=$3
             and c.profile_hash=($4::jsonb->>s.vault_id::text)
             and (c.outcome<>'FAILED' or c.classified_at>now()-interval '1 hour'))
      order by s.created_at desc, s.id
      limit $5`,
    [
      input.spaceId,
      vaults,
      input.classifierKey,
      JSON.stringify(input.profileHashByVault),
      input.limit,
    ],
  );
  return result.rows.map((row) => ({
    sourceId: row.source_id,
    sourceHash: row.sha256,
    spaceId: input.spaceId,
    vaultId: row.vault_id,
    title: row.title ?? "",
    markdown: row.source_markdown,
  }));
}

export async function recordSourceClassification(
  db: Postgres,
  input: {
    sourceId: string;
    sourceHash: string;
    spaceId: string;
    classifierKey: string;
    profileHash: string;
    profileRevisionId: string | null;
    providerKind: "OLLAMA_LOCAL" | "ANTHROPIC";
    model: string;
    promptVersion: string;
    outcome: "CLASSIFIED" | "UNKNOWN" | "FAILED";
    labels: ClassificationLabel[];
    selected: string[];
    language: string | null;
  },
): Promise<void> {
  await db.pool.query(
    `insert into source_classifications(
       source_id,source_hash,classifier_key,profile_hash,profile_revision_id,space_id,
       provider_kind,model,prompt_version,outcome,labels,selected,language)
     values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::text[],$13)
     on conflict (source_id,source_hash,classifier_key,profile_hash) do update
       set outcome=excluded.outcome, labels=excluded.labels,
           selected=excluded.selected, language=excluded.language,
           classified_at=now()`,
    [
      input.sourceId,
      input.sourceHash,
      input.classifierKey,
      input.profileHash,
      input.profileRevisionId,
      input.spaceId,
      input.providerKind,
      input.model,
      input.promptVersion,
      input.outcome,
      JSON.stringify(input.labels),
      input.selected,
      input.language,
    ],
  );
}

export interface SourceClassificationView {
  /** The reviewer's kinds when decided, else the latest proposal's. */
  kinds: string[];
  status: "DECIDED" | "PROPOSED" | "UNKNOWN" | "NOT_CLASSIFIED";
  proposal: {
    outcome: "CLASSIFIED" | "UNKNOWN";
    labels: ClassificationLabel[];
    selected: string[];
    language: string | null;
    model: string;
    profileHash: string;
    classifiedAt: string;
  } | null;
  decision: { kinds: string[]; note: string; decidedAt: string } | null;
}

/** The space and vault of a source within the given spaces and vaults. */
export async function sourceInScope(
  db: Postgres,
  input: {
    sourceId: string;
    spaceIds: readonly string[];
    vaultIds: readonly string[];
  },
): Promise<{ spaceId: string; vaultId: string } | null> {
  const source = await db.pool.query<{ space_id: string; vault_id: string }>(
    `select space_id,vault_id from sources
      where id=$1 and space_id=any($2::uuid[]) and vault_id=any($3::uuid[])`,
    [input.sourceId, input.spaceIds, input.vaultIds],
  );
  const row = source.rows[0];
  return row ? { spaceId: row.space_id, vaultId: row.vault_id } : null;
}

export async function sourceClassification(
  db: Postgres,
  sourceId: string,
): Promise<SourceClassificationView> {
  const proposal = await db.pool.query<{
    outcome: "CLASSIFIED" | "UNKNOWN";
    labels: ClassificationLabel[];
    selected: string[];
    language: string | null;
    model: string;
    profile_hash: string;
    classified_at: Date;
  }>(
    `select c.outcome,c.labels,c.selected,c.language,c.model,c.profile_hash,
            c.classified_at
       from source_classifications c join sources s on s.id=c.source_id
      where c.source_id=$1 and c.source_hash=s.sha256 and c.outcome<>'FAILED'
      order by c.classified_at desc limit 1`,
    [sourceId],
  );
  const decision = await db.pool.query<{
    kinds: string[];
    note: string;
    decided_at: Date;
  }>(
    `select d.kinds,d.note,d.decided_at
       from source_classification_decisions d join sources s on s.id=d.source_id
      where d.source_id=$1 and d.source_hash=s.sha256`,
    [sourceId],
  );
  const p = proposal.rows[0];
  const d = decision.rows[0];
  return {
    kinds: d ? d.kinds : p ? p.selected : [],
    status: d
      ? "DECIDED"
      : p
        ? p.outcome === "CLASSIFIED"
          ? "PROPOSED"
          : "UNKNOWN"
        : "NOT_CLASSIFIED",
    proposal: p
      ? {
          outcome: p.outcome,
          labels: p.labels,
          selected: p.selected,
          language: p.language,
          model: p.model,
          profileHash: p.profile_hash,
          classifiedAt: new Date(p.classified_at).toISOString(),
        }
      : null,
    decision: d
      ? {
          kinds: d.kinds,
          note: d.note,
          decidedAt: new Date(d.decided_at).toISOString(),
        }
      : null,
  };
}

/** Records a reviewer's kinds for the source's current revision. */
export async function setClassificationDecision(
  db: Postgres,
  input: { sourceId: string; kinds: string[]; note: string; actorId: string },
): Promise<boolean> {
  const result = await db.pool.query(
    `insert into source_classification_decisions(source_id,source_hash,kinds,note,decided_by)
     select id,sha256,$2::text[],$3,$4 from sources where id=$1
     on conflict (source_id,source_hash) do update
       set kinds=excluded.kinds, note=excluded.note,
           decided_by=excluded.decided_by, decided_at=now()`,
    [input.sourceId, input.kinds, input.note, input.actorId],
  );
  return (result.rowCount ?? 0) > 0;
}
