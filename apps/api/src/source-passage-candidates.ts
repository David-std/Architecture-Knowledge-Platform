import { createHash } from "node:crypto";
import {
  SourcePassageCandidate as SourcePassageCandidateSchema,
  SourceDiscovery as SourceDiscoverySchema,
  type SourceDiscovery,
  type SourcePassageCandidate,
  type SourcePassageReference,
  type SourceReaderObservation,
} from "@akp/contracts";
export type { SourcePassageCandidate } from "@akp/contracts";

import { boundedUnitLexicalRecallQuery } from "@akp/retrieval";
import { PostgresAuthorizationPort, type Postgres } from "@akp/postgres";
import {
  hasSpaceAccess,
  hasUnrestrictedPathAccess,
  type Actor,
} from "./auth.js";
import {
  sourceMarkdownIntegrityValid,
  type SourceMarkdownIntegrityRow,
} from "./source-artifact-integrity.js";

export function sourcePassageQueryTerms(query: string): string | null {
  const anchors = sourceAnchorLexicalQuery(query);
  return anchors
    ? boundedUnitLexicalRecallQuery(anchors.replace(/\s*\|\s*/gu, " "))
    : null;
}
/**
 * Safe recall expansion for original SOURCE passages only. Common interrogative
 * words are not evidence anchors. Source custody/Reader rules still apply.
 * This is not a claim that a single matching word answers the question.
 */
const SOURCE_DISCOVERY_STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "are",
  "was",
  "has",
  "had",
  "not",
  "what",
  "which",
  "where",
  "when",
  "why",
  "whose",
  "whom",
  "how",
  "does",
  "did",
  "with",
  "from",
  "that",
  "this",
  "those",
  "these",
  "there",
  "their",
  "would",
  "should",
  "could",
  "about",
  "into",
  "through",
  "between",
  "within",
  "many",
  "much",
  "have",
  "been",
  "were",
  "your",
  "las",
  "los",
  "del",
  "una",
  "uno",
  "son",
  "fue",
  "con",
  "por",
  "hay",
  "sin",
  "sus",
  "mas",
  "que",
  "cual",
  "cuales",
  "como",
  "cuando",
  "donde",
  "para",
  "porque",
  "desde",
  "hasta",
  "entre",
  "sobre",
  "esta",
  "este",
  "estos",
  "estas",
  "tiene",
  "tienen",
  "seria",
  "puede",
  "pueden",
  "cuantos",
  "cuanto",
  "quien",
  "quienes",
]);

export function sourceAnchorLexicalQuery(query: string): string | null {
  if (query.length > 256) return null;
  const terms = [
    ...new Set(
      query
        .normalize("NFC")
        .toLocaleLowerCase("und")
        .match(/[\p{L}\p{N}]+/gu) ?? [],
    ),
  ]
    .filter(
      (token) =>
        token.length >= 3 &&
        token.length <= 64 &&
        !SOURCE_DISCOVERY_STOP_WORDS.has(
          token.normalize("NFD").replace(/\p{M}/gu, ""),
        ),
    )
    .slice(0, 8);
  if (!terms.length) return null;
  return terms.join(" | ");
}

/**
 * Resolve source:read independently of knowledge:read. Pathless SOURCE rows
 * require an unrestricted source membership and a whole-vault DB grant.
 */
export async function sourceReadVaultsForRetrieval(
  db: Postgres,
  actor: Actor,
  spaceId: string,
  requestedVaults: readonly string[],
): Promise<string[]> {
  if (
    !requestedVaults.length ||
    !hasSpaceAccess(actor, spaceId, "source:read") ||
    !hasUnrestrictedPathAccess(actor, spaceId, "source:read") ||
    (actor.principalKind === "AGENT_PROCESS" &&
      (!actor.principalVaultId ||
        requestedVaults.some((vaultId) => vaultId !== actor.principalVaultId)))
  )
    return [];

  let resolved;
  try {
    resolved = await new PostgresAuthorizationPort(db).resolveVaultScope({
      userId: actor.id,
      spaceId,
      permission: "source:read",
      federated: true,
    });
  } catch (error) {
    if (
      error instanceof Error &&
      [
        "VAULT_ACCESS_DENIED",
        "VAULT_SCOPE_NOT_FOUND",
        "SPACE_ACCESS_DENIED",
      ].includes(error.message)
    )
      return [];
    throw error;
  }
  const requested = new Set(requestedVaults);
  return resolved.vaultIds.filter(
    (vaultId) =>
      requested.has(vaultId) &&
      resolved.accessByVault[vaultId]?.pathPrefix === null &&
      resolved.accessByVault[vaultId]?.permissions.includes("source:read"),
  );
}

interface IndexedSourcePassageRow extends SourceMarkdownIntegrityRow {
  source_artifact_id: string;
  vault_id: string;
  unit_key: string;
  unit_type: string;
  heading_path: string[];
  body: string;
  body_sha256: string;
  source_span_sha256: string;
  locator: Record<string, unknown>;
  structural_order: number;
  lexical_score: number;
}

/**
 * SQL-authorized candidate discovery across full SOURCE artifacts. Unlike
 * SearchHit, no candidate can enter canonical evidence admission implicitly.
 */
export async function discoverSourcePassageCandidates(
  db: Postgres,
  input: {
    spaceId: string;
    authorizedSourceVaultIds: readonly string[];
    query: string;
    limit?: number;
    recallMode?: "PAIR" | "ANCHOR";
  },
): Promise<SourcePassageCandidate[]> {
  const vaultIds = [...new Set(input.authorizedSourceVaultIds)];
  if (!vaultIds.length) return [];
  const terms =
    input.recallMode === "ANCHOR"
      ? sourceAnchorLexicalQuery(input.query)
      : sourcePassageQueryTerms(input.query);
  if (!terms) throw new Error("SOURCE_UNIT_QUERY_INVALID");
  const limit = Math.min(24, Math.max(1, Math.trunc(input.limit ?? 12)));
  const rows = await db.pool.query<IndexedSourcePassageRow>(
    `select s.id source_id,s.sha256 source_sha256,
            s.media_type source_media_type,
            a.id source_artifact_id,a.source_hash artifact_source_hash,
            a.extractor,a.extractor_version,a.configuration_hash,
            a.structured_content_hash,a.document_artifact,
            a.source_markdown,a.source_markdown_hash,
            a.source_markdown_renderer_version,
            s.vault_id,u.unit_key,u.unit_type,u.heading_path,
            u.body,u.body_sha256,u.source_span_sha256,
            u.locator,u.structural_order,
            ts_rank_cd(to_tsvector('simple',u.body),
                       to_tsquery('simple',$3)) lexical_score
       from source_projection_units u
       join sources s on s.id=u.source_id
       join source_artifacts a on a.id=u.source_artifact_id
       join vaults v on v.id=s.vault_id and v.space_id=s.space_id
      where s.space_id=$1
        and s.vault_id=any($2::uuid[])
        and s.status='ACTIVE' and v.enabled
        and a.kind='document-artifact'
        and a.source_id=s.id and a.source_hash=s.sha256
        and a.id=(select recent.id from source_artifacts recent
                  where recent.source_id=s.id and recent.kind='document-artifact'
                  order by recent.created_at desc,recent.id desc limit 1)
        and u.source_sha256=s.sha256
        and u.markdown_sha256=a.source_markdown_hash
        and to_tsvector('simple',u.body) @@ to_tsquery('simple',$3)
      order by lexical_score desc,s.id,u.structural_order,u.unit_key
      limit $4`,
    [input.spaceId, vaultIds, terms, limit],
  );
  const candidates: SourcePassageCandidate[] = [];
  // A single SQL snapshot may yield several units for one immutable artifact.
  // Verify its full Markdown once, then verify every atomic unit separately.
  const verifiedArtifacts = new Map<string, string>();
  for (const row of rows.rows) {
    const identity = row.source_sha256 + ":" + row.source_markdown_hash;
    const priorIdentity = verifiedArtifacts.get(row.source_artifact_id);
    if (priorIdentity !== undefined && priorIdentity !== identity) {
      throw new Error("SOURCE_PASSAGE_INTEGRITY_FAILED");
    }
    if (priorIdentity === undefined) {
      if (!sourceMarkdownIntegrityValid(row)) {
        throw new Error("SOURCE_PASSAGE_INTEGRITY_FAILED");
      }
      verifiedArtifacts.set(row.source_artifact_id, identity);
    }
    const { startChar, endChar } = row.locator;
    const markdown = row.source_markdown!;
    if (
      typeof startChar !== "number" ||
      typeof endChar !== "number" ||
      !Number.isSafeInteger(startChar) ||
      !Number.isSafeInteger(endChar) ||
      startChar < 0 ||
      endChar <= startChar ||
      endChar > markdown.length ||
      createHash("sha256").update(row.body, "utf8").digest("hex") !==
        row.body_sha256 ||
      createHash("sha256")
        .update(markdown.slice(startChar, endChar), "utf8")
        .digest("hex") !== row.source_span_sha256
    )
      throw new Error("SOURCE_PASSAGE_INTEGRITY_FAILED");
    candidates.push(
      SourcePassageCandidateSchema.parse({
        kind: "SOURCE_PASSAGE",
        candidateOnly: true,
        canonicalKnowledge: false,
        trustTier: "MACHINE_EXTRACTED",
        sourceId: row.source_id,
        sourceArtifactId: row.source_artifact_id,
        vaultId: row.vault_id,
        sourceSha256: row.source_sha256,
        markdownSha256: row.source_markdown_hash!,
        unitKey: row.unit_key,
        unitType: row.unit_type,
        headingPath: row.heading_path,
        structuralOrder: row.structural_order,
        body: row.body,
        bodySha256: row.body_sha256,
        originalSpanSha256: row.source_span_sha256,
        locator: { startChar, endChar },
        lexicalScore: Number(row.lexical_score),
      }),
    );
  }
  return candidates;
}

/** Only immutable SOURCE identities, never original text, enter ContextPacket. */
export function sourceDiscoveryFromCandidates(
  status: SourceDiscovery["status"],
  candidates: readonly SourcePassageCandidate[],
  readerObservations?: readonly SourceReaderObservation[],
): SourceDiscovery {
  return SourceDiscoverySchema.parse({
    candidateOnly: true,
    status,
    ...(readerObservations?.length
      ? { readerObservations: readerObservations.slice(0, 6) }
      : {}),
    references: candidates.slice(0, 6).map((candidate) => ({
      kind: candidate.kind,
      candidateOnly: true,
      canonicalKnowledge: false,
      sourceId: candidate.sourceId,
      sourceArtifactId: candidate.sourceArtifactId,
      vaultId: candidate.vaultId,
      sourceSha256: candidate.sourceSha256,
      markdownSha256: candidate.markdownSha256,
      unitKey: candidate.unitKey,
      bodySha256: candidate.bodySha256,
      originalSpanSha256: candidate.originalSpanSha256,
      locator: candidate.locator,
    })),
  });
}

function sourceReferenceIdentity(value: SourcePassageReference): string {
  return [
    value.sourceId,
    value.sourceArtifactId,
    value.vaultId,
    value.sourceSha256,
    value.markdownSha256,
    value.unitKey,
    value.bodySha256,
    value.originalSpanSha256,
    value.locator.startChar,
    value.locator.endChar,
  ].join(":");
}

/**
 * Revalidate an exact previously surfaced SOURCE unit by immutable identity,
 * independently of its current retrieval rank. A reranking cannot revoke
 * an otherwise unchanged source; actual custody and access changes can.
 */
async function currentSourceReference(
  db: Postgres,
  spaceId: string,
  ref: SourcePassageReference,
): Promise<boolean> {
  const result = await db.pool.query<IndexedSourcePassageRow>(
    `select s.id source_id,s.sha256 source_sha256,
            s.media_type source_media_type,
            a.id source_artifact_id,a.source_hash artifact_source_hash,
            a.extractor,a.extractor_version,a.configuration_hash,
            a.structured_content_hash,a.document_artifact,
            a.source_markdown,a.source_markdown_hash,
            a.source_markdown_renderer_version,
            s.vault_id,u.unit_key,u.unit_type,u.heading_path,
            u.body,u.body_sha256,u.source_span_sha256,
            u.locator,u.structural_order,0::float8 lexical_score
       from source_projection_units u
       join source_artifacts a on a.id=u.source_artifact_id
       join sources s on s.id=u.source_id
       join vaults v on v.id=s.vault_id and v.space_id=s.space_id
      where s.space_id=$1 and s.vault_id=$2
        and s.id=$3 and s.sha256=$4 and s.status='ACTIVE'
        and v.enabled
        and a.id=$5 and a.source_id=s.id
        and a.kind='document-artifact' and a.source_hash=s.sha256
        and a.source_markdown_hash=$6
        and a.id=(select current.id from source_artifacts current
                  where current.source_id=s.id
                    and current.kind='document-artifact'
                  order by current.created_at desc,current.id desc limit 1)
        and u.unit_key=$7 and u.source_id=s.id
        and u.source_sha256=s.sha256
        and u.markdown_sha256=a.source_markdown_hash
        and u.body_sha256=$8 and u.source_span_sha256=$9
      limit 1`,
    [
      spaceId,
      ref.vaultId,
      ref.sourceId,
      ref.sourceSha256,
      ref.sourceArtifactId,
      ref.markdownSha256,
      ref.unitKey,
      ref.bodySha256,
      ref.originalSpanSha256,
    ],
  );
  const row = result.rows[0];
  if (!row || !sourceMarkdownIntegrityValid(row)) return false;
  const loc = row.locator;
  const start = loc.startChar;
  const end = loc.endChar;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    typeof start !== "number" ||
    typeof end !== "number" ||
    start !== ref.locator.startChar ||
    end !== ref.locator.endChar ||
    start < 0 ||
    end <= start ||
    end > row.source_markdown!.length
  )
    return false;
  return (
    createHash("sha256").update(row.body, "utf8").digest("hex") ===
      ref.bodySha256 &&
    createHash("sha256")
      .update(row.source_markdown!.slice(start, end), "utf8")
      .digest("hex") === ref.originalSpanSha256
  );
}

export async function sourceDiscoveryStillReadable(
  db: Postgres,
  actor: Actor,
  spaceId: string,
  _query: string,
  discovery: SourceDiscovery,
): Promise<boolean> {
  if (!discovery.references.length) {
    return !discovery.readerObservations?.length;
  }
  if (discovery.status !== "SEARCHED") return false;
  const seen = new Set<string>();
  const refs = discovery.references;
  for (const ref of refs) {
    const key = sourceReferenceIdentity(ref);
    if (seen.has(key)) return false;
    seen.add(key);
  }
  // Observations must only refer to an actual frozen source reference.
  if (
    discovery.readerObservations?.some(
      (observation) =>
        !refs.some(
          (ref) =>
            ref.sourceArtifactId === observation.sourceArtifactId &&
            ref.unitKey === observation.unitKey,
        ),
    )
  )
    return false;
  const vaultIds = [...new Set(refs.map((ref) => ref.vaultId))];
  try {
    const allowed = await sourceReadVaultsForRetrieval(
      db,
      actor,
      spaceId,
      vaultIds,
    );
    if (vaultIds.some((vaultId) => !allowed.includes(vaultId))) return false;
    for (const ref of refs) {
      if (!(await currentSourceReference(db, spaceId, ref))) return false;
    }
    const finalScope = await sourceReadVaultsForRetrieval(
      db,
      actor,
      spaceId,
      vaultIds,
    );
    return vaultIds.every((vaultId) => finalScope.includes(vaultId));
  } catch {
    return false;
  }
}

/**
 * Bounded rank-only fusion. Query assistance can improve cross-language
 * candidate discovery, but it cannot change SOURCE trust or evidence truth.
 * Separate pools prevent a large first lexical result set from starving the
 * newly discovered source-family candidates.
 */
export function mergeSourcePassageVariantPools(
  pools: readonly (readonly SourcePassageCandidate[])[],
  limit: number,
): SourcePassageCandidate[] {
  const selected: SourcePassageCandidate[] = [];
  const seen = new Set<string>();
  const cap = Math.min(24, Math.max(1, Math.trunc(limit)));
  const depth = Math.max(0, ...pools.map((pool) => pool.length));
  for (let rank = 0; rank < depth && selected.length < cap; rank++) {
    for (const pool of pools) {
      const candidate = pool[rank];
      if (!candidate) continue;
      const id = [
        candidate.sourceArtifactId,
        candidate.unitKey,
        candidate.bodySha256,
        candidate.originalSpanSha256,
      ].join(":");
      if (seen.has(id)) continue;
      seen.add(id);
      selected.push(candidate);
      if (selected.length >= cap) break;
    }
  }
  return selected;
}

/**
 * Shared authorized source discovery for Search and Context. One caller
 * cannot independently alter SOURCE scope, failure semantics or admission.
 */
export async function runAuthorizedSourceDiscovery(
  db: Postgres,
  actor: Actor,
  input: {
    spaceId: string;
    vaultIds: readonly string[];
    query: string;
    limit: number;
    /** Audited, already persisted query variants from the same retrieval. */
    queryVariants?: readonly string[];
  },
): Promise<{
  status: SourceDiscovery["status"];
  candidates: SourcePassageCandidate[];
}> {
  if (
    !sourcePassageQueryTerms(input.query) &&
    !sourceAnchorLexicalQuery(input.query) &&
    !(input.queryVariants ?? []).some(
      (query) =>
        sourcePassageQueryTerms(query) || sourceAnchorLexicalQuery(query),
    )
  ) {
    return { status: "QUERY_UNSUPPORTED", candidates: [] };
  }
  try {
    const eligible = await sourceReadVaultsForRetrieval(
      db,
      actor,
      input.spaceId,
      input.vaultIds,
    );
    if (!eligible.length) {
      return { status: "NO_SOURCE_READ_SCOPE", candidates: [] };
    }
    // The main retrieval already performed query assistance and recorded its
    // authorized trace. Reuse only those bounded variants. Never call another
    // query transformer here, and never treat rewrites as evidence.
    const queries = [
      ...new Set([input.query, ...(input.queryVariants ?? []).slice(0, 3)]),
    ]
      .filter(
        (query) =>
          query.length <= 256 && sourcePassageQueryTerms(query) !== null,
      )
      .slice(0, 4);
    const orderedPools: SourcePassageCandidate[][] = [];
    for (const query of queries) {
      orderedPools.push(
        await discoverSourcePassageCandidates(db, {
          spaceId: input.spaceId,
          authorizedSourceVaultIds: eligible,
          query,
          limit: Math.min(24, Math.max(1, input.limit)),
        }),
      );
    }
    const cap = Math.min(24, Math.max(1, input.limit));
    const precise = mergeSourcePassageVariantPools(orderedPools, cap);
    // A bilingual question about an English original may share only a
    // product name or number. Retain a bounded broad anchor fallback when
    // exact-term pair discovery does not fill the candidate budget.
    const fallback =
      precise.length < cap && sourceAnchorLexicalQuery(input.query)
        ? await discoverSourcePassageCandidates(db, {
            spaceId: input.spaceId,
            authorizedSourceVaultIds: eligible,
            query: input.query,
            limit: cap,
            recallMode: "ANCHOR",
          })
        : [];
    const candidates = [
      ...precise,
      ...mergeSourcePassageVariantPools([fallback], cap).filter(
        (candidate) =>
          !precise.some(
            (existing) =>
              existing.sourceArtifactId === candidate.sourceArtifactId &&
              existing.unitKey === candidate.unitKey &&
              existing.bodySha256 === candidate.bodySha256,
          ),
      ),
    ].slice(0, cap);
    const stillAuthorized = await sourceReadVaultsForRetrieval(
      db,
      actor,
      input.spaceId,
      eligible,
    );
    if (eligible.some((vaultId) => !stillAuthorized.includes(vaultId))) {
      return { status: "UNAVAILABLE", candidates: [] };
    }
    return { status: "SEARCHED", candidates };
  } catch {
    return { status: "UNAVAILABLE", candidates: [] };
  }
}
