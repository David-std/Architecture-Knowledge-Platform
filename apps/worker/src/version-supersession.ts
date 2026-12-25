import {
  compareEditions,
  documentEdition,
  editionSimilarity,
  requiredEditionSimilarity,
  type CompilationPlan,
} from "@akp/compiler";
import type { Postgres } from "@akp/postgres";

interface EditionCandidate {
  /** Approved document id; absent for a draft still awaiting review. */
  documentId?: string;
  externalId: string;
  title: string;
  /** Draft content; approved bodies are read only for family matches. */
  content?: string;
}

interface EditionMatch extends EditionCandidate {
  similarity: number;
}

export interface VersionSupersessionScope {
  spaceId: string;
  vaultId: string | null;
  sourceId: string;
  title: string;
}

/** Characters of a body compared; the similarity itself caps words too. */
const MAXIMUM_BODY_CHARACTERS = 200_000;

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u;

function frontmatterOf(content: string): string | null {
  return FRONTMATTER.exec(content)?.[1] ?? null;
}

function frontmatterScalar(frontmatter: string, field: string): string | null {
  const match = new RegExp(`^${field}:[ \t]*(.+?)[ \t]*$`, "mu").exec(
    frontmatter,
  );
  if (!match) return null;
  const raw = match[1]!;
  if (raw.startsWith('"')) {
    try {
      return String(JSON.parse(raw));
    } catch {
      return null;
    }
  }
  return raw.replace(/^'(.*)'$/u, "$1");
}

/** Identity of a proposed draft, read from its frontmatter. */
function draftIdentity(
  content: string,
): { externalId: string; title: string; sourceId: string | null } | null {
  const frontmatter = frontmatterOf(content);
  if (!frontmatter) return null;
  const externalId = frontmatterScalar(frontmatter, "id");
  const title = frontmatterScalar(frontmatter, "title");
  if (!externalId || !title) return null;
  return {
    externalId,
    title,
    sourceId: frontmatterScalar(frontmatter, "source_id"),
  };
}

/**
 * Editions already approved in the vault, plus drafts other sources have
 * proposed and that still await review. Uploading several editions together
 * compiles them before any is approved; a relation to a draft resolves once
 * that draft is published and is inert if it is rejected.
 */
async function editionCandidates(
  db: Postgres,
  scope: VersionSupersessionScope & { vaultId: string },
  pathPrefix: string | null,
): Promise<EditionCandidate[]> {
  const approved = await db.pool.query<{
    id: string;
    external_id: string;
    title: string;
  }>(
    `
    select id,external_id,title
      from knowledge_documents
     where space_id=$1 and vault_id=$2
       and path like 'managed/%'
       and lifecycle in ('ACTIVE','DISPUTED')
       and external_id is not null
       and coalesce(frontmatter->>'source_id','')<>$3
       and ($4::text is null or path=$4 or path like $4 || '/%')
    `,
    [scope.spaceId, scope.vaultId, scope.sourceId, pathPrefix],
  );
  const pending = await db.pool.query<{ content: string }>(
    `
    select change->>'content' content
      from reviews r
     cross join lateral jsonb_array_elements(
       coalesce(r.impact_manifest->'proposedChanges','[]'::jsonb)) change
     where r.space_id=$1 and r.vault_id=$2
       and r.status in ('PENDING','CHANGES_REQUESTED')
    union all
    select change->>'content'
      from ingest_jobs j
     cross join lateral jsonb_array_elements(
       coalesce(j.stage_outputs->'plan'->'proposedChanges','[]'::jsonb)) change
     where j.space_id=$1 and j.vault_id=$2
       and j.state not in ('COMPLETED','FAILED','CANCELLED','REVIEW_REQUIRED')
    `,
    [scope.spaceId, scope.vaultId],
  );
  const byExternalId = new Map<string, EditionCandidate>();
  for (const row of approved.rows)
    byExternalId.set(row.external_id, {
      documentId: row.id,
      externalId: row.external_id,
      title: row.title,
    });
  for (const row of pending.rows) {
    const identity = row.content ? draftIdentity(row.content) : null;
    if (
      !identity ||
      identity.sourceId === scope.sourceId ||
      byExternalId.has(identity.externalId)
    )
      continue;
    byExternalId.set(identity.externalId, {
      externalId: identity.externalId,
      title: identity.title,
      content: row.content,
    });
  }
  return [...byExternalId.values()];
}

/** Bodies of the approved candidates that passed the title filter. */
async function approvedBodies(
  db: Postgres,
  documentIds: string[],
): Promise<Map<string, string>> {
  if (documentIds.length === 0) return new Map();
  const result = await db.pool.query<{ id: string; body: string }>(
    `select id,left(body_cache,$2) body
       from knowledge_documents
      where id = any($1::uuid[])`,
    [documentIds, MAXIMUM_BODY_CHARACTERS],
  );
  return new Map(result.rows.map((row) => [row.id, row.body]));
}

const percent = (similarity: number) => `${Math.round(similarity * 100)}%`;

function declaresSource(content: string, sourceId: string): boolean {
  const frontmatter = frontmatterOf(content);
  if (!frontmatter) return false;
  return new RegExp(
    `^source_id:\\s*["']?${sourceId.replace(/[^0-9a-f-]/giu, "")}["']?\\s*$`,
    "mu",
  ).test(frontmatter);
}

/** The proposed document that represents the compiled source itself. */
export function sourceDraft(
  plan: CompilationPlan,
  sourceId: string,
): CompilationPlan["proposedChanges"][number] | undefined {
  const drafts = plan.proposedChanges.filter(
    (change) => change.operation === "CREATE" || change.operation === "UPDATE",
  );
  return (
    drafts.find((change) => declaresSource(change.content, sourceId)) ??
    (drafts.length === 1 ? drafts[0] : undefined)
  );
}

/**
 * Adds a YAML list field to a Markdown document's frontmatter. A field the
 * draft already declares is left as written: the author's relation wins.
 */
export function withFrontmatterList(
  content: string,
  field: string,
  values: readonly string[],
): string {
  const match = FRONTMATTER.exec(content);
  if (!match || values.length === 0) return content;
  const frontmatter = match[1]!;
  if (new RegExp(`^${field}\\s*:`, "mu").test(frontmatter)) return content;
  const lines = values.map((value) => `  - ${JSON.stringify(value)}`);
  const updated = `${frontmatter}\n${field}:\n${lines.join("\n")}`;
  return content.replace(frontmatter, () => updated);
}

/**
 * Proposes `supersedes` / `superseded_by` relations when the compiled source
 * is a newer or older edition of an existing document in the same vault and
 * path scope: same title family, an edition order, and enough shared text
 * (see `requiredEditionSimilarity`). Approval puts the relation in canonical Git; the index then
 * derives the older edition's SUPERSEDED lifecycle. Removing the relation in
 * review leaves both editions active.
 */
export async function proposeVersionSupersession(
  db: Postgres,
  scope: VersionSupersessionScope,
  pathPrefix: string | null,
  plan: CompilationPlan,
): Promise<CompilationPlan> {
  if (!scope.vaultId) return plan;
  const draft = sourceDraft(plan, scope.sourceId);
  if (!draft) return plan;
  const edition = documentEdition(scope.title);
  if (!edition.version && !edition.date) return plan;

  const existing = await editionCandidates(
    db,
    { ...scope, vaultId: scope.vaultId },
    pathPrefix,
  );
  // The title family and edition order are the first filter; content
  // evidence then decides, because a year in a title often names the subject
  // rather than an edition.
  const ordered = existing.flatMap((candidate) => {
    const other = documentEdition(candidate.title);
    const order = compareEditions(edition, other);
    return order === 1 || order === -1
      ? [
          {
            candidate,
            order,
            required: requiredEditionSimilarity(edition, other),
          },
        ]
      : [];
  });
  if (ordered.length === 0) return plan;
  const bodies = await approvedBodies(
    db,
    ordered.flatMap(({ candidate }) =>
      candidate.documentId && candidate.content === undefined
        ? [candidate.documentId]
        : [],
    ),
  );
  const draftBody = draft.content.slice(0, MAXIMUM_BODY_CHARACTERS);
  const older: EditionMatch[] = [];
  const newer: EditionMatch[] = [];
  for (const { candidate, order, required } of ordered) {
    const body =
      candidate.content ??
      (candidate.documentId ? bodies.get(candidate.documentId) : undefined);
    if (body === undefined) continue;
    const similarity = editionSimilarity(
      draftBody,
      body.slice(0, MAXIMUM_BODY_CHARACTERS),
    );
    if (similarity < required) continue;
    (order === 1 ? older : newer).push({ ...candidate, similarity });
  }
  if (older.length === 0 && newer.length === 0) return plan;

  let content = draft.content;
  content = withFrontmatterList(
    content,
    "supersedes",
    older.map((candidate) => candidate.externalId),
  );
  content = withFrontmatterList(
    content,
    "superseded_by",
    newer.map((candidate) => candidate.externalId),
  );
  const reasons = [
    ...older.map(
      (candidate) =>
        `Newer edition of "${candidate.title}" (${candidate.externalId}), ${percent(candidate.similarity)} shared text; approving marks that document superseded.`,
    ),
    ...newer.map(
      (candidate) =>
        `Older edition of "${candidate.title}" (${candidate.externalId}), ${percent(candidate.similarity)} shared text; approving marks this draft superseded.`,
    ),
  ];
  return {
    ...plan,
    proposedChanges: plan.proposedChanges.map((change) =>
      change === draft
        ? { ...change, content, reasons: [...change.reasons, ...reasons] }
        : change,
    ),
    impactedDocumentIds: [
      ...new Set([
        ...plan.impactedDocumentIds,
        ...older.flatMap((candidate) =>
          candidate.documentId ? [candidate.documentId] : [],
        ),
      ]),
    ],
    // Conflicts name approved documents; drafts appear in the reasons only.
    conflicts: [
      ...plan.conflicts,
      ...older.flatMap((candidate) =>
        candidate.documentId
          ? [
              {
                existingDocumentId: candidate.documentId,
                explanation: `This source is a newer edition of "${candidate.title}" (${percent(candidate.similarity)} shared text).`,
                proposedStatus: "SUPERSEDED" as const,
              },
            ]
          : [],
      ),
      ...newer.flatMap((candidate) =>
        candidate.documentId
          ? [
              {
                existingDocumentId: candidate.documentId,
                explanation: `This source is an older edition of "${candidate.title}" (${percent(candidate.similarity)} shared text); the existing document stays current.`,
                proposedStatus: "UNCHANGED" as const,
              },
            ]
          : [],
      ),
    ],
  };
}
