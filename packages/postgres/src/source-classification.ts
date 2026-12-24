/**
 * Proposed knowledge kinds of ingested sources (ADR 0005 D3). A proposal is
 * keyed by source revision, classifier and active profile revision, so any
 * change classifies again; a reviewer's decision for the current revision
 * wins over every proposal. Nothing here changes trust, review state,
 * permissions or the original.
 */
import type { Postgres } from "./index.js";

/**
 * A verbatim passage of the classified text that supports a label, located by
 * UTF-16 offsets into that text. Absent when the classifier gave no passage or
 * its passage is not in the text.
 */
export interface ClassificationEvidence {
  quote: string;
  start: number;
  end: number;
  /**
   * The page of the original the passage falls on. Never stored: the API
   * resolves it from the text's page markers when it serves the label.
   */
  page?: number;
  /**
   * Where the passage's unit sits on that page, as fractions of the page.
   * Never stored: the API reads it from the extraction the passage was
   * located in, and only when that unit has geometry.
   */
  boxes?: Array<{ x: number; y: number; width: number; height: number }>;
}

export interface ClassificationLabel {
  kind: string;
  score: number;
  evidence?: ClassificationEvidence | null;
}

export type ModelResidencyValue =
  "LOCAL_ONLY" | "ORG_APPROVED" | "EXTERNAL_ALLOWED";

export type ClassificationWithheldReason =
  | "SOURCE_LOCAL_ONLY"
  | "SOURCE_ORG_APPROVED"
  | "SOURCE_NO_PAID"
  | "PROFILE_RESIDENCY";

export interface PendingClassificationSource {
  sourceId: string;
  sourceHash: string;
  spaceId: string;
  vaultId: string;
  title: string;
  markdown: string;
  /** The source's own data boundary, which every model stage must honour. */
  modelResidency: ModelResidencyValue;
  modelCostPolicy: "NO_PAID" | "PAID_ALLOWED";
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
    model_residency: ModelResidencyValue;
    model_cost_policy: "NO_PAID" | "PAID_ALLOWED";
  }>(
    `select s.id source_id,s.sha256,s.vault_id,s.title,a.source_markdown,
            s.model_residency,s.model_cost_policy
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
    modelResidency: row.model_residency,
    modelCostPolicy: row.model_cost_policy,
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
    providerKind:
      "OLLAMA_LOCAL" | "ANTHROPIC" | "OPENAI_COMPATIBLE" | "ASSISTANT";
    model: string;
    promptVersion: string;
    outcome: "CLASSIFIED" | "UNKNOWN" | "FAILED" | "WITHHELD";
    labels: ClassificationLabel[];
    selected: string[];
    language: string | null;
    withheldReason?: ClassificationWithheldReason | null;
  },
): Promise<void> {
  await db.pool.query(
    `insert into source_classifications(
       source_id,source_hash,classifier_key,profile_hash,profile_revision_id,space_id,
       provider_kind,model,prompt_version,outcome,labels,selected,language,
       withheld_reason)
     values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::text[],$13,$14)
     on conflict (source_id,source_hash,classifier_key,profile_hash) do update
       set outcome=excluded.outcome, labels=excluded.labels,
           selected=excluded.selected, language=excluded.language,
           withheld_reason=excluded.withheld_reason, classified_at=now()`,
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
      input.outcome === "WITHHELD" ? (input.withheldReason ?? null) : null,
    ],
  );
}

export interface SourceClassificationView {
  /** The reviewer's kinds when decided, else the latest proposal's. */
  kinds: string[];
  status: "DECIDED" | "PROPOSED" | "UNKNOWN" | "WITHHELD" | "NOT_CLASSIFIED";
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
  /**
   * Set when no proposal exists because the source's data boundary forbade
   * the space's classifier from reading it.
   */
  withheld: {
    reason: ClassificationWithheldReason;
    model: string;
    recordedAt: string;
  } | null;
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
      where c.source_id=$1 and c.source_hash=s.sha256
        and c.outcome in ('CLASSIFIED','UNKNOWN')
      order by c.classified_at desc limit 1`,
    [sourceId],
  );
  const withheld = await db.pool.query<{
    withheld_reason: ClassificationWithheldReason;
    model: string;
    classified_at: Date;
  }>(
    `select c.withheld_reason,c.model,c.classified_at
       from source_classifications c join sources s on s.id=c.source_id
      where c.source_id=$1 and c.source_hash=s.sha256 and c.outcome='WITHHELD'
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
  const w = withheld.rows[0];
  return {
    kinds: d ? d.kinds : p ? p.selected : [],
    status: d
      ? "DECIDED"
      : p
        ? p.outcome === "CLASSIFIED"
          ? "PROPOSED"
          : "UNKNOWN"
        : w
          ? "WITHHELD"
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
    withheld:
      w && !p
        ? {
            reason: w.withheld_reason,
            model: w.model,
            recordedAt: new Date(w.classified_at).toISOString(),
          }
        : null,
  };
}

/**
 * The kinds a reviewer decided for one revision of a source, or null when no
 * reviewer has decided that revision. A machine proposal is never returned:
 * only a decision may narrow what the compiler proposes for the source.
 */
export async function decidedSourceKinds(
  db: Postgres,
  input: { spaceId: string; sourceId: string; sourceHash: string },
): Promise<string[] | null> {
  const result = await db.pool.query<{ kinds: string[] }>(
    `select d.kinds
       from source_classification_decisions d join sources s on s.id=d.source_id
      where d.source_id=$1 and d.source_hash=$2 and s.space_id=$3`,
    [input.sourceId, input.sourceHash, input.spaceId],
  );
  const row = result.rows[0];
  return row ? [...row.kinds] : null;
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

/**
 * Of the given documents, those with evidence from a source whose reviewer
 * decision for its current revision includes one of `kinds`. Only decisions
 * count: a machine proposal is advisory and never makes a document match.
 * Evidence and source must share the document's space and vault, so the
 * facet can only narrow a caller's already authorized candidates.
 */
export async function documentsWithDecidedSourceKinds(
  db: Postgres,
  input: {
    spaceId: string;
    documentIds: readonly string[];
    kinds: readonly string[];
  },
): Promise<Set<string>> {
  if (input.documentIds.length === 0 || input.kinds.length === 0)
    return new Set();
  const result = await db.pool.query<{ document_id: string }>(
    `select distinct de.document_id
       from document_evidence de
       join knowledge_documents d on d.id=de.document_id
       join evidence e on e.id=de.evidence_id
        and e.space_id=d.space_id
        and e.vault_id is not distinct from d.vault_id
       join sources s on s.id=e.source_id
        and s.space_id=d.space_id
        and s.vault_id is not distinct from d.vault_id
       join source_classification_decisions c
         on c.source_id=s.id and c.source_hash=s.sha256
      where de.document_id=any($1::uuid[])
        and d.space_id=$2
        and c.kinds && $3::text[]`,
    [[...new Set(input.documentIds)], input.spaceId, [...new Set(input.kinds)]],
  );
  return new Set(result.rows.map((row) => String(row.document_id)));
}

/**
 * The extracted Markdown a classifier reads for a source: its latest
 * non-empty rendered artifact, the same text `pendingClassificationSources`
 * hands the classifier. Evidence offsets point into this text.
 */
/** The newest extraction of a source: its Markdown and the artifact it was rendered from. */
export async function latestSourceRendering(
  db: Postgres,
  sourceId: string,
): Promise<{ markdown: string; documentArtifact: unknown } | null> {
  const result = await db.pool.query<{
    source_markdown: string;
    document_artifact: unknown;
  }>(
    `select source_markdown, document_artifact from source_artifacts
      where source_id=$1 and source_markdown is not null
        and length(source_markdown)>0
      order by created_at desc limit 1`,
    [sourceId],
  );
  const row = result.rows[0];
  return row
    ? { markdown: row.source_markdown, documentArtifact: row.document_artifact }
    : null;
}
