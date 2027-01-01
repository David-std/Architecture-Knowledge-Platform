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
import {
  readActiveEmbeddingGenerationsByActivation,
  readKnowledgeDocumentsByPath,
  readVaultLexicalRevisions,
  type Postgres,
} from "@akp/postgres";
import {
  QueryEmbeddingService,
  embeddingPassageText,
  madeByService,
  markdownDocumentTitle,
  parseKnowledgeUnits,
} from "@akp/retrieval";
import { activeDescriptor } from "./index-readiness.js";

export interface AsOfContext {
  requested: string;
  revision: string;
  committedAt: string;
  /** `<vault>:<path>` of the documents whose indexed text is not their text at R. */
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
  /** Opening text of the document at R, for document-context inputs. */
  documentLead: string;
}

const MANAGED_REVISION = /(?:^|\+)managed:([0-9a-f]{40})\b/u;
/** Historical documents read per request; beyond it the response says so. */
export const MAX_AS_OF_DOCUMENTS = 200;

type AsOfStore = Pick<
  GitKnowledgeStore,
  "commitAt" | "changedPathsBetween" | "showFile"
>;

/** One document of one base: two bases may use the same path. */
const replacedKey = (vaultId: string, path: string) => `${vaultId}:${path}`;

export async function resolveAsOfContext(
  db: Postgres,
  /** The managed repository as each base sees it: its own folder. */
  storeOf: (vaultId: string) => Promise<AsOfStore>,
  input: {
    asOf: string;
    spaceId: string;
    vaultIds: readonly string[];
    /** The caller's current path authority: history never widens access. */
    authorize: (path: string, vaultId?: string) => boolean;
  },
): Promise<AsOfContext> {
  const stores = new Map<string, AsOfStore>();
  for (const vaultId of input.vaultIds)
    stores.set(vaultId, await storeOf(vaultId));
  const [anyStore] = stores.values();
  // The history of commits is one for the repository, whichever base asks.
  const commit = (await anyStore?.commitAt(input.asOf)) ?? null;
  if (!commit) throw new Error("AS_OF_BEFORE_FIRST_REVISION");
  const projections = await readVaultLexicalRevisions(db, {
    spaceId: input.spaceId,
    vaultIds: input.vaultIds,
  });
  const warnings = ["AS_OF_MANAGED_KNOWLEDGE_ONLY"];
  const replaced = new Set<string>();
  const changedPaths = new Set<string>();
  for (const row of projections) {
    const head = MANAGED_REVISION.exec(row.lexical_revision ?? "")?.[1];
    const store = stores.get(row.vault_id);
    if (!head || !store || head === commit.revision) continue;
    for (const change of await store.changedPathsBetween(
      commit.revision,
      head,
    )) {
      const path = managedPath(change.path);
      changedPaths.add(path);
      replaced.add(replacedKey(row.vault_id, path));
    }
  }
  if (!changedPaths.size)
    return {
      ...commit,
      requested: input.asOf,
      replaced,
      units: [],
      warnings,
    };

  // A changed path belongs to the vault whose document row carries it,
  // tombstoned rows included (a document deleted since R existed at R).
  const documents = await readKnowledgeDocumentsByPath(db, {
    spaceId: input.spaceId,
    vaultIds: input.vaultIds,
    paths: [...changedPaths],
  });
  const rows = documents
    .filter(
      (row) =>
        replaced.has(replacedKey(row.vault_id, row.path)) &&
        input.authorize(row.path, row.vault_id),
    )
    .slice(0, MAX_AS_OF_DOCUMENTS);
  if (documents.length > rows.length) warnings.push("AS_OF_HISTORY_TRUNCATED");
  const units: HistoricalUnit[] = [];
  for (const row of rows) {
    const raw = await readAt(
      stores.get(row.vault_id)!,
      commit.revision,
      row.path,
    );
    if (raw === null) continue; // created after R
    const parsed = matter(raw);
    const data = parsed.data as Record<string, unknown>;
    if (isSupersededAt(data)) continue;
    const title = markdownDocumentTitle(data.title, parsed.content, row.path);
    const documentLead = parsed.content.trim().slice(0, 600);
    for (const unit of parseKnowledgeUnits(title, parsed.content)) {
      if (unit.unitType === "DOCUMENT" || !unit.body.trim()) continue;
      units.push({
        documentId: row.id,
        vaultId: row.vault_id,
        path: row.path,
        externalId: row.external_id,
        title,
        type: typeof data.type === "string" ? data.type : "note",
        trust: row.trust_tier as SearchHit["trust"],
        headingPath: [...unit.headingPath],
        body: unit.body,
        documentLead,
      });
    }
  }
  return {
    ...commit,
    requested: input.asOf,
    replaced,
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

/** The whole file of a managed document at a revision. */
export async function documentFileAt(
  store: Pick<GitKnowledgeStore, "showFile">,
  revision: string,
  documentPath: string,
): Promise<string | null> {
  return readAt(store, revision, documentPath);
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
    !(vaultId
      ? context.replaced.has(replacedKey(vaultId, path))
      : [...context.replaced].some((key) => key.endsWith(`:${path}`)));
}

const TOKEN = /[\p{L}\p{N}]+/gu;
const tokens = (text: string) =>
  (text.toLowerCase().match(TOKEN) ?? []).filter((token) => token.length > 1);

/** BM25 over the historical units, as search hits at revision R. */
const TRUST_ORDER: readonly SearchHit["trust"][] = TrustTier.options;

/** Historical units embedded per request; beyond it the response says so. */
export const MAX_AS_OF_EMBEDDED_UNITS = 256;

/**
 * Historical units ranked by similarity to the query, with the vault's active
 * embedding generation (its model and passage input form), so they compete
 * with indexed vectors on the same terms. Null when no generation is active
 * or its provider is unavailable.
 */
export async function historicalVectorOrder(
  db: Postgres,
  context: AsOfContext,
  query: string,
  service: Pick<
    QueryEmbeddingService,
    "embedQuery" | "embedPassages"
  > = new QueryEmbeddingService(),
): Promise<Map<HistoricalUnit, number> | null> {
  if (!context.units.length) return null;
  const vaultIds = [...new Set(context.units.map((unit) => unit.vaultId))];
  const generations = await readActiveEmbeddingGenerationsByActivation(
    db,
    vaultIds,
  );
  const byVault = new Map(
    generations.map((row) => [row.vault_id, activeDescriptor(row)]),
  );
  const ranked: Array<{ unit: HistoricalUnit; similarity: number }> = [];
  for (const vaultId of vaultIds) {
    const generation = byVault.get(vaultId);
    // What a document said before is not sent to a service: its sources may
    // have been others then.
    if (!generation || madeByService(generation)) {
      context.warnings.push(`AS_OF_VECTOR_UNAVAILABLE:${vaultId}`);
      continue;
    }
    const units = context.units.filter((unit) => unit.vaultId === vaultId);
    const embedded = units.slice(0, MAX_AS_OF_EMBEDDED_UNITS);
    if (embedded.length < units.length)
      context.warnings.push(`AS_OF_VECTOR_PARTIAL:${vaultId}`);
    try {
      const queryVector = await service.embedQuery(query, generation);
      const vectors = await service.embedPassages(
        embedded.map((unit) =>
          embeddingPassageText(
            {
              body: unit.body,
              title: unit.title,
              headingPath: unit.headingPath,
              documentLead: unit.documentLead,
            },
            generation.inputStrategy,
          ),
        ),
        generation,
      );
      vectors.forEach((vector, index) =>
        ranked.push({
          unit: embedded[index]!,
          similarity: cosine(queryVector, vector),
        }),
      );
    } catch {
      context.warnings.push(`AS_OF_VECTOR_UNAVAILABLE:${vaultId}`);
    }
  }
  if (!ranked.length) return null;
  ranked.sort((left, right) => right.similarity - left.similarity);
  return new Map(ranked.map((entry, rank) => [entry.unit, rank]));
}

function cosine(left: readonly number[], right: readonly number[]): number {
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index]! * right[index]!;
    leftNorm += left[index]! ** 2;
    rightNorm += right[index]! ** 2;
  }
  return dot / (Math.sqrt(leftNorm * rightNorm) || 1);
}

export function historicalHits(
  context: AsOfContext,
  query: string,
  limit: number,
  /** The request's trust floor, applied as on every indexed channel. */
  minimumTrust?: SearchHit["trust"],
  /** Vector ranks of historical units, fused with their lexical ranks. */
  vectorOrder?: ReadonlyMap<HistoricalUnit, number> | null,
): SearchHit[] {
  const terms = [...new Set(tokens(query))];
  const floor = minimumTrust ? TRUST_ORDER.indexOf(minimumTrust) : -1;
  const units = context.units.filter(
    (unit) => TRUST_ORDER.indexOf(unit.trust) >= floor,
  );
  if (!units.length) return [];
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
  const lexical = docs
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
    .sort((left, right) => right.score - left.score);
  const lexicalRank = new Map(
    lexical.map((entry, rank) => [entry.index, { rank, score: entry.score }]),
  );
  // Reciprocal-rank fusion of the lexical and vector orders.
  const candidates = units
    .map((unit, index) => {
      const lexicalEntry = lexicalRank.get(index);
      const vectorRank = vectorOrder?.get(unit);
      const fused =
        (lexicalEntry ? 1 / (60 + lexicalEntry.rank + 1) : 0) +
        (vectorRank !== undefined ? 1 / (60 + vectorRank + 1) : 0);
      return { unit, lexicalEntry, vectorRank, fused };
    })
    .filter((entry) => entry.fused > 0)
    .sort((left, right) => right.fused - left.fused)
    .slice(0, limit);
  return candidates.map(({ unit, lexicalEntry, vectorRank, fused }) => {
    const contributions: NonNullable<SearchHit["fusionContributions"]> = [];
    if (lexicalEntry)
      contributions.push({
        channel: "as-of-lexical",
        rank: lexicalEntry.rank + 1,
        channelWeight: 1,
        reason: "text of the document at the as-of revision",
        rawScore: lexicalEntry.score,
        candidateRevision: context.revision,
      });
    if (vectorRank !== undefined)
      contributions.push({
        channel: "as-of-vector",
        rank: vectorRank + 1,
        channelWeight: 1,
        reason: "embedding of the text at the as-of revision",
        candidateRevision: context.revision,
      });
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
      score: fused,
      reasons: [
        `as-of ${context.revision.slice(0, 12)} ${contributions
          .map((entry) => entry.channel.replace("as-of-", ""))
          .join("+")}`,
      ],
      fusionContributions: contributions,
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
