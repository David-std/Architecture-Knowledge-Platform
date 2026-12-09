/**
 * As-of retrieval (ADR 0007): search the approved knowledge as it stood at a
 * managed Git revision. Documents unchanged since that revision keep their
 * current index; documents created, changed or deleted after it are left out
 * of every indexed channel and read from Git at the revision instead, then
 * scored lexically and fused with the indexed candidates.
 */
import matter from "gray-matter";
import { TrustTier, type SearchHit } from "@akp/contracts";
import type { GitKnowledgeStore } from "@akp/git-store";
import type { Postgres } from "@akp/postgres";
import { markdownDocumentTitle, parseKnowledgeUnits } from "@akp/retrieval";

export interface AsOfContext {
  requested: string;
  revision: string;
  committedAt: string;
  /** Managed document paths whose indexed text is not their text at R. */
  replaced: ReadonlySet<string>;
  /** Units of those documents as they stood at R (absent ones omitted). */
  units: readonly HistoricalUnit[];
  warnings: string[];
}

export interface HistoricalUnit {
  documentId: string;
  vaultId: string;
  path: string;
  externalId: string | null;
  title: string;
  type: string;
  trust: SearchHit["trust"];
  headingPath: string[];
  body: string;
}

const MANAGED_REVISION = /(?:^|\+)managed:([0-9a-f]{40})\b/u;
/** Historical documents read per request; beyond it the response says so. */
export const MAX_AS_OF_DOCUMENTS = 200;

export async function resolveAsOfContext(
  db: Postgres,
  store: Pick<
    GitKnowledgeStore,
    "commitAt" | "changedPathsBetween" | "showFile"
  >,
  input: {
    asOf: string;
    spaceId: string;
    vaultIds: readonly string[];
    /** The caller's current path authority: history never widens access. */
    authorize: (path: string, vaultId?: string) => boolean;
  },
): Promise<AsOfContext> {
  const commit = await store.commitAt(input.asOf);
  if (!commit) throw new Error("AS_OF_BEFORE_FIRST_REVISION");
  const projections = await db.pool.query<{
    vault_id: string;
    lexical_revision: string | null;
  }>(
    `select vault_id,lexical_revision from vault_index_revisions
      where space_id=$1 and vault_id=any($2::uuid[])`,
    [input.spaceId, input.vaultIds],
  );
  const projected = new Set(
    projections.rows
      .map((row) => MANAGED_REVISION.exec(row.lexical_revision ?? "")?.[1])
      .filter((value): value is string => Boolean(value)),
  );
  const warnings = ["AS_OF_MANAGED_KNOWLEDGE_ONLY"];
  const changedPaths = new Set<string>();
  for (const head of projected) {
    if (head === commit.revision) continue;
    for (const change of await store.changedPathsBetween(commit.revision, head))
      changedPaths.add(managedPath(change.path));
  }
  if (!changedPaths.size)
    return {
      ...commit,
      requested: input.asOf,
      replaced: changedPaths,
      units: [],
      warnings,
    };

  // A changed path belongs to the vault whose document row carries it,
  // tombstoned rows included (a document deleted since R existed at R).
  const documents = await db.pool.query<{
    id: string;
    vault_id: string;
    path: string;
    external_id: string | null;
    trust_tier: SearchHit["trust"];
  }>(
    `select id,vault_id,path,external_id,trust_tier from knowledge_documents
      where space_id=$1 and vault_id=any($2::uuid[]) and path=any($3::text[])`,
    [input.spaceId, input.vaultIds, [...changedPaths]],
  );
  const rows = documents.rows
    .filter((row) => input.authorize(row.path, row.vault_id))
    .slice(0, MAX_AS_OF_DOCUMENTS);
  if (documents.rows.length > rows.length)
    warnings.push("AS_OF_HISTORY_TRUNCATED");
  const units: HistoricalUnit[] = [];
  for (const row of rows) {
    const raw = await readAt(store, commit.revision, row.path);
    if (raw === null) continue; // created after R
    const parsed = matter(raw);
    const data = parsed.data as Record<string, unknown>;
    if (isSupersededAt(data)) continue;
    const title = markdownDocumentTitle(data.title, parsed.content, row.path);
    for (const unit of parseKnowledgeUnits(title, parsed.content)) {
      if (unit.unitType === "DOCUMENT" || !unit.body.trim()) continue;
      units.push({
        documentId: row.id,
        vaultId: row.vault_id,
        path: row.path,
        externalId: row.external_id,
        title,
        type: typeof data.type === "string" ? data.type : "note",
        trust: row.trust_tier,
        headingPath: [...unit.headingPath],
        body: unit.body,
      });
    }
  }
  return {
    ...commit,
    requested: input.asOf,
    replaced: changedPaths,
    units,
    warnings,
  };
}

function managedPath(repositoryPath: string): string {
  const normalized = repositoryPath.replace(/\\/g, "/");
  return normalized.startsWith("managed/")
    ? normalized
    : `managed/${normalized}`;
}

/** A managed document's Markdown body (without frontmatter) at a revision. */
export async function documentBodyAt(
  store: Pick<GitKnowledgeStore, "showFile">,
  revision: string,
  documentPath: string,
): Promise<string | null> {
  const raw = await readAt(store, revision, documentPath);
  return raw === null ? null : matter(raw).content;
}

async function readAt(
  store: Pick<GitKnowledgeStore, "showFile">,
  revision: string,
  documentPath: string,
): Promise<string | null> {
  // Managed files may sit at the repository root or under managed/.
  for (const candidate of [
    documentPath.replace(/^managed\//u, ""),
    documentPath,
  ]) {
    try {
      return await store.showFile(revision, candidate);
    } catch (error) {
      if ((error as Error)?.name !== "GitKnowledgeFileNotFoundError")
        throw error;
    }
  }
  return null;
}

function isSupersededAt(frontmatter: Record<string, unknown>): boolean {
  const status = String(frontmatter.status ?? "").toLowerCase();
  return status === "superseded" || status === "deprecated";
}

/** Path filter for indexed channels: unchanged managed documents only. */
export function asOfPathAuthorizer(
  context: AsOfContext,
  base: (path: string, vaultId?: string) => boolean,
): (path: string, vaultId?: string) => boolean {
  return (path, vaultId) =>
    base(path, vaultId) &&
    path.startsWith("managed/") &&
    !context.replaced.has(path);
}

const TOKEN = /[\p{L}\p{N}]+/gu;
const tokens = (text: string) =>
  (text.toLowerCase().match(TOKEN) ?? []).filter((token) => token.length > 1);

/** BM25 over the historical units, as search hits at revision R. */
const TRUST_ORDER: readonly SearchHit["trust"][] = TrustTier.options;

export function historicalHits(
  context: AsOfContext,
  query: string,
  limit: number,
  /** The request's trust floor, applied as on every indexed channel. */
  minimumTrust?: SearchHit["trust"],
): SearchHit[] {
  const terms = [...new Set(tokens(query))];
  const floor = minimumTrust ? TRUST_ORDER.indexOf(minimumTrust) : -1;
  const units = context.units.filter(
    (unit) => TRUST_ORDER.indexOf(unit.trust) >= floor,
  );
  if (!terms.length || !units.length) return [];
  const docs = units.map((unit) =>
    tokens(`${unit.headingPath.join(" ")} ${unit.body}`),
  );
  const averageLength =
    docs.reduce((sum, words) => sum + words.length, 0) / docs.length || 1;
  const documentFrequency = new Map(
    terms.map((term) => [
      term,
      docs.filter((words) => words.includes(term)).length,
    ]),
  );
  const scored = docs
    .map((words, index) => {
      let score = 0;
      for (const term of terms) {
        const frequency = words.filter((word) => word === term).length;
        if (!frequency) continue;
        const df = documentFrequency.get(term) ?? 0;
        const idf = Math.log(1 + (docs.length - df + 0.5) / (df + 0.5));
        score +=
          (idf * frequency * 2.2) /
          (frequency + 1.2 * (0.25 + (0.75 * words.length) / averageLength));
      }
      return { index, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, limit);
  return scored.map(({ index, score }, rank) => {
    const unit = units[index]!;
    return {
      documentId: unit.documentId,
      vaultId: unit.vaultId,
      headingPath: unit.headingPath,
      document: {
        externalId: unit.externalId,
        path: unit.path,
        title: unit.title,
      },
      revision: context.revision,
      title: unit.title,
      type: unit.type,
      trust: unit.trust,
      lifecycle: "ACTIVE",
      refreshStatus: "HISTORICAL",
      score,
      reasons: [`as-of ${context.revision.slice(0, 12)} lexical`],
      fusionContributions: [
        {
          channel: "as-of-lexical",
          rank: rank + 1,
          channelWeight: 1,
          reason: "text of the document at the as-of revision",
          rawScore: score,
          candidateRevision: context.revision,
        },
      ],
      excerpt:
        unit.body.length > 1200 ? `${unit.body.slice(0, 1200)}…` : unit.body,
      citations: [`${unit.path}@${context.revision}`],
      warnings: ["AS_OF_HISTORICAL_TEXT"],
    };
  });
}

/**
 * An indexed hit of a document unchanged since R: its text is the text at R,
 * so it cites R like every other hit of an as-of answer.
 */
export function atRevision(hit: SearchHit, revision: string): SearchHit {
  return {
    ...hit,
    revision,
    citations: hit.citations.map((citation) =>
      /^managed\/.+@[0-9a-f]{40}$/u.test(citation)
        ? citation.replace(/@[0-9a-f]{40}$/u, `@${revision}`)
        : citation,
    ),
  };
}

/** Reciprocal-rank fusion of indexed and historical candidates. */
export function fuseAsOf(
  indexed: readonly SearchHit[],
  historical: readonly SearchHit[],
  revision: string,
  /** Shared across fusions so one indexed hit stays one object. */
  retargeted: WeakMap<SearchHit, SearchHit> = new WeakMap(),
): SearchHit[] {
  const fused = new Map<SearchHit, number>();
  indexed.forEach((hit, rank) => {
    let atR = retargeted.get(hit);
    if (!atR) {
      atR = atRevision(hit, revision);
      retargeted.set(hit, atR);
    }
    fused.set(atR, 1 / (60 + rank + 1));
  });
  historical.forEach((hit, rank) => fused.set(hit, 1 / (60 + rank + 1)));
  return [...fused.entries()]
    .sort((left, right) => right[1] - left[1])
    .map(([hit]) => hit);
}
