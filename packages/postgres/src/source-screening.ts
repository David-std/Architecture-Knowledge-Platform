/**
 * Advisory screening results for ingested documents. A result belongs to one
 * document revision (its content hash) and one screener (provider, model,
 * digest and prompt version), so changed documents and changed screeners are
 * screened again. A reviewer's override for the current revision wins over
 * any screener. Results never alter the document or its trust tier.
 */
import { createHash } from "node:crypto";
import type { Postgres } from "./index.js";

/** UTF-16 range of the document body the screener flagged, with its reason. */
export interface ScreeningFinding {
  start: number;
  end: number;
  reason: string;
}

export interface ScreenerIdentity {
  providerKind:
    "OLLAMA_LOCAL" | "ANTHROPIC" | "OPENAI_COMPATIBLE" | "ASSISTANT";
  model: string;
  modelDigest?: string;
  promptVersion: string;
}

export function screenerKey(identity: ScreenerIdentity): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        identity.providerKind,
        identity.model,
        identity.modelDigest ?? null,
        identity.promptVersion,
      ]),
    )
    .digest("hex");
}

export interface PendingScreeningDocument {
  documentId: string;
  contentHash: string;
  vaultId: string;
  path: string;
  body: string;
  /**
   * The strictest boundary of the sources the document's evidence comes
   * from; a document with no source evidence has none of its own.
   */
  modelResidency: "LOCAL_ONLY" | "ORG_APPROVED" | "EXTERNAL_ALLOWED";
  modelCostPolicy: "NO_PAID" | "PAID_ALLOWED";
}

export type ScreeningWithheldReason =
  "SOURCE_LOCAL_ONLY" | "SOURCE_ORG_APPROVED" | "SOURCE_NO_PAID";

/**
 * Documents of the space whose current revision has no result from this
 * screener. Failed attempts are retried after an hour.
 */
export async function pendingScreeningDocuments(
  db: Postgres,
  input: { spaceId: string; screenerKey: string; limit: number },
): Promise<PendingScreeningDocument[]> {
  const result = await db.pool.query<{
    id: string;
    content_hash: string;
    vault_id: string;
    path: string;
    body_cache: string;
    model_residency: PendingScreeningDocument["modelResidency"];
    model_cost_policy: PendingScreeningDocument["modelCostPolicy"];
  }>(
    `select d.id,d.content_hash,d.vault_id,d.path,d.body_cache,
            case when bool_or(src.model_residency='LOCAL_ONLY') then 'LOCAL_ONLY'
                 when bool_or(src.model_residency='ORG_APPROVED') then 'ORG_APPROVED'
                 else 'EXTERNAL_ALLOWED' end model_residency,
            case when bool_or(src.model_cost_policy='NO_PAID') then 'NO_PAID'
                 else 'PAID_ALLOWED' end model_cost_policy
       from knowledge_documents d
       left join document_evidence de on de.document_id=d.id
       left join evidence e on e.id=de.evidence_id
       left join sources src on src.id=e.source_id
      where d.space_id=$1 and d.content_hash is not null
        and d.body_cache is not null
        and not exists (
          select 1 from source_screenings s
           where s.document_id=d.id and s.content_hash=d.content_hash
             and s.screener_key=$2
             and (s.outcome<>'FAILED' or s.screened_at>now()-interval '1 hour'))
      group by d.id
      order by d.updated_at desc nulls last, d.id
      limit $3`,
    [input.spaceId, input.screenerKey, input.limit],
  );
  return result.rows.map((row) => ({
    documentId: row.id,
    contentHash: row.content_hash,
    vaultId: row.vault_id,
    path: row.path,
    body: row.body_cache,
    modelResidency: row.model_residency,
    modelCostPolicy: row.model_cost_policy,
  }));
}

export async function recordSourceScreening(
  db: Postgres,
  input: {
    documentId: string;
    contentHash: string;
    spaceId: string;
    screener: ScreenerIdentity;
    outcome: "CLEAR" | "FLAGGED" | "FAILED" | "WITHHELD";
    findings: ScreeningFinding[];
    withheldReason?: ScreeningWithheldReason;
  },
): Promise<void> {
  await db.pool.query(
    `insert into source_screenings(document_id,content_hash,screener_key,space_id,
                                   provider_kind,model,prompt_version,outcome,findings,
                                   withheld_reason)
     values($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)
     on conflict (document_id,content_hash,screener_key) do update
       set outcome=excluded.outcome, findings=excluded.findings,
           withheld_reason=excluded.withheld_reason, screened_at=now()`,
    [
      input.documentId,
      input.contentHash,
      screenerKey(input.screener),
      input.spaceId,
      input.screener.providerKind,
      input.screener.model,
      input.screener.promptVersion,
      input.outcome,
      JSON.stringify(input.findings),
      input.withheldReason ?? null,
    ],
  );
}

export interface DocumentScreening {
  outcome: "CLEAR" | "FLAGGED" | "NOT_SCREENED";
  /** First flagged reason, when flagged by a screener. */
  reason?: string;
  findings: ScreeningFinding[];
  decidedBy: "SCREENER" | "REVIEWER" | null;
  model?: string;
  screenedAt?: string;
}

/**
 * Effective screening of each document's current revision: a reviewer
 * override, else the latest completed screener result, else NOT_SCREENED.
 */
export async function documentScreenings(
  db: Postgres,
  documentIds: string[],
): Promise<Map<string, DocumentScreening>> {
  const screenings = new Map<string, DocumentScreening>();
  if (!documentIds.length) return screenings;
  const result = await db.pool.query<{
    id: string;
    override_outcome: "CLEAR" | "FLAGGED" | null;
    override_note: string | null;
    override_at: Date | null;
    outcome: "CLEAR" | "FLAGGED" | null;
    findings: ScreeningFinding[] | null;
    model: string | null;
    screened_at: Date | null;
  }>(
    `select d.id, o.outcome override_outcome, o.note override_note,
            o.decided_at override_at, s.outcome, s.findings, s.model, s.screened_at
       from knowledge_documents d
       left join source_screening_overrides o
         on o.document_id=d.id and o.content_hash=d.content_hash
       left join lateral (
         select outcome,findings,model,screened_at from source_screenings
          where document_id=d.id and content_hash=d.content_hash
            and outcome in ('CLEAR','FLAGGED')
          order by screened_at desc limit 1) s on true
      where d.id=any($1::uuid[])`,
    [documentIds],
  );
  for (const row of result.rows) {
    const findings = row.findings ?? [];
    if (row.override_outcome)
      screenings.set(row.id, {
        outcome: row.override_outcome,
        ...(row.override_note ? { reason: row.override_note } : {}),
        findings: row.override_outcome === "FLAGGED" ? findings : [],
        decidedBy: "REVIEWER",
        screenedAt: new Date(row.override_at!).toISOString(),
      });
    else if (row.outcome)
      screenings.set(row.id, {
        outcome: row.outcome,
        ...(findings[0] ? { reason: findings[0].reason } : {}),
        findings,
        decidedBy: "SCREENER",
        ...(row.model ? { model: row.model } : {}),
        screenedAt: new Date(row.screened_at!).toISOString(),
      });
    else
      screenings.set(row.id, {
        outcome: "NOT_SCREENED",
        findings: [],
        decidedBy: null,
      });
  }
  return screenings;
}

export interface VaultScreeningSummary {
  documents: number;
  screened: number;
  flagged: number;
  flaggedDocuments: Array<{
    documentId: string;
    path: string;
    screening: DocumentScreening;
  }>;
}

export async function vaultScreeningSummary(
  db: Postgres,
  vaultId: string,
  documentIds: string[],
): Promise<VaultScreeningSummary> {
  const paths = await db.pool.query<{ id: string; path: string }>(
    "select id,path from knowledge_documents where vault_id=$1 and id=any($2::uuid[])",
    [vaultId, documentIds],
  );
  const screenings = await documentScreenings(
    db,
    paths.rows.map((row) => row.id),
  );
  const flaggedDocuments = paths.rows
    .filter((row) => screenings.get(row.id)?.outcome === "FLAGGED")
    .map((row) => ({
      documentId: row.id,
      path: row.path,
      screening: screenings.get(row.id)!,
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
  return {
    documents: paths.rows.length,
    screened: [...screenings.values()].filter(
      (screening) => screening.outcome !== "NOT_SCREENED",
    ).length,
    flagged: flaggedDocuments.length,
    flaggedDocuments,
  };
}

/** The space of an enabled vault, or undefined. */
export async function enabledVaultSpace(
  db: Postgres,
  vaultId: string,
): Promise<string | undefined> {
  const vault = await db.pool.query<{ space_id: string }>(
    "select space_id from vaults where id=$1 and enabled",
    [vaultId],
  );
  return vault.rows[0]?.space_id;
}

/** Ids of the vault's documents under a path prefix (all when null). */
export async function vaultDocumentIdsUnderPrefix(
  db: Postgres,
  vaultId: string,
  pathPrefix: string | null,
): Promise<string[]> {
  const documents = await db.pool.query<{ id: string }>(
    `select id from knowledge_documents
        where vault_id=$1 and ($2::text is null or path like $2 || '%')`,
    [vaultId, pathPrefix],
  );
  return documents.rows.map((row) => row.id);
}

/** The vault of a knowledge document, or undefined. */
export async function knowledgeDocumentVault(
  db: Postgres,
  documentId: string,
): Promise<string | undefined> {
  const document = await db.pool.query<{ vault_id: string }>(
    "select vault_id from knowledge_documents where id=$1",
    [documentId],
  );
  return document.rows[0]?.vault_id;
}

/** Records a reviewer's decision for the document's current revision. */
export async function setScreeningOverride(
  db: Postgres,
  input: {
    documentId: string;
    outcome: "CLEAR" | "FLAGGED";
    note: string;
    actorId: string;
  },
): Promise<boolean> {
  const result = await db.pool.query(
    `insert into source_screening_overrides(document_id,content_hash,outcome,note,decided_by)
     select id,content_hash,$2,$3,$4 from knowledge_documents
      where id=$1 and content_hash is not null
     on conflict (document_id,content_hash) do update
       set outcome=excluded.outcome, note=excluded.note,
           decided_by=excluded.decided_by, decided_at=now()`,
    [input.documentId, input.outcome, input.note, input.actorId],
  );
  return (result.rowCount ?? 0) > 0;
}

export interface ToLookAt {
  /** Why the whole of it, when it is all of it. */
  reason: string | null;
  /** Why some of its pages, when it is known which. */
  pages: ReadonlyMap<number, string> | null;
}

/** Documents whose original has to be looked at, with why and where. */
export async function documentsToLookAt(
  db: Postgres,
  documentIds: readonly string[],
): Promise<Map<string, ToLookAt>> {
  if (!documentIds.length) return new Map();
  const result = await db.pool.query<{
    id: string;
    reason: string | null;
    pages: unknown;
  }>(
    `select id,frontmatter->>'look_at_original' reason,
            frontmatter->'look_at_pages' pages
       from knowledge_documents
      where id=any($1::uuid[])
        and frontmatter ?| array['look_at_original','look_at_pages']`,
    [[...new Set(documentIds)]],
  );
  return new Map(
    result.rows.map(({ id, reason, pages }) => [
      id,
      {
        reason,
        pages:
          pages && typeof pages === "object"
            ? new Map(
                Object.entries(pages).flatMap(([why, numbers]) =>
                  Array.isArray(numbers)
                    ? numbers.map((page) => [Number(page), why] as const)
                    : [],
                ),
              )
            : null,
      },
    ]),
  );
}
