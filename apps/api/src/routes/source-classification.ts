/**
 * Proposed knowledge kinds of a source (ADR 0005 D3). Readers of the vault,
 * agents included, see the proposal, the reviewer's decision and the profile
 * kinds it was drawn from. Only a reviewer can record the kinds for the
 * current revision; the decision is audited and grants no authority.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DocumentArtifact, renderSourceArtifactSegments } from "@akp/contracts";
import {
  latestSourceRendering,
  setClassificationDecision,
  sourceClassification,
  sourceInScope,
  type ClassificationLabel,
  type Postgres,
} from "@akp/postgres";
import { sourcePageAt } from "@akp/retrieval";
import { actorOf, audit, requirePermission } from "../auth.js";
import { vaultProfileContext } from "../review-policy.js";
import { authorizedVaultIds } from "./knowledge.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const Decision = z
  .object({
    kinds: z.array(z.string().min(1).max(120)).max(12),
    note: z.string().trim().min(1).max(500),
  })
  .strict();

async function readableSource(
  db: Postgres,
  request: Parameters<typeof actorOf>[0],
  sourceId: string,
  permission: "source:read" | "knowledge:curate",
): Promise<{ spaceId: string; vaultId: string } | null> {
  if (!UUID.test(sourceId)) return null;
  const scope = await authorizedVaultIds(
    db,
    actorOf(request),
    permission,
    true,
  );
  if (!scope.vaultIds.length) return null;
  return sourceInScope(db, {
    sourceId,
    spaceIds: scope.spaces,
    vaultIds: scope.vaultIds,
  });
}

/**
 * The page boxes of the unit a passage lies in, when the Markdown is exactly
 * the rendering of the stored artifact and the passage does not cross units.
 */
function passageBoxes(
  segments: ReturnType<typeof renderSourceArtifactSegments> | null,
  start: number,
  end: number,
): NonNullable<ClassificationLabel["evidence"]>["boxes"] {
  const segment = segments?.find(
    (candidate) => candidate.start <= start && end <= candidate.end,
  );
  const boxes = segment?.item.locator.page_boxes;
  return boxes?.length ? boxes : undefined;
}

/**
 * Adds to each label's passage the page of the original it falls on, read
 * from the page markers of the extracted Markdown the passage was located
 * in, and, when the extractor recorded where that unit sits on the page, its
 * boxes for the viewer to highlight. A passage whose offsets no longer
 * select its quote in that text (the source was extracted again) gets no
 * page rather than a wrong one.
 */
export function withEvidencePages(
  labels: ClassificationLabel[],
  rendering: { markdown: string; documentArtifact?: unknown } | null,
): ClassificationLabel[] {
  const markdown = rendering?.markdown ?? null;
  let segments: ReturnType<typeof renderSourceArtifactSegments> | null = null;
  const artifact = DocumentArtifact.safeParse(rendering?.documentArtifact);
  if (artifact.success) {
    const rendered = renderSourceArtifactSegments(artifact.data);
    if (rendered.map((segment) => segment.text).join("\n\n") === markdown)
      segments = rendered;
  }
  return labels.map((label) => {
    const evidence = label.evidence;
    if (!evidence || markdown === null) return label;
    if (markdown.slice(evidence.start, evidence.end) !== evidence.quote)
      return label;
    const page = sourcePageAt(markdown, evidence.start);
    if (page === undefined) return label;
    const boxes = passageBoxes(segments, evidence.start, evidence.end);
    return {
      ...label,
      evidence: { ...evidence, page, ...(boxes ? { boxes } : {}) },
    };
  });
}

export function registerSourceClassificationRoutes(
  app: FastifyInstance,
  db: Postgres,
): void {
  app.get<{ Params: { id: string } }>(
    "/v1/sources/:id/classification",
    { preHandler: requirePermission("source:read") },
    async (request, reply) => {
      const source = await readableSource(
        db,
        request,
        request.params.id,
        "source:read",
      );
      if (!source) return reply.code(404).send({ code: "SOURCE_NOT_FOUND" });
      const profile = await vaultProfileContext(
        db,
        source.spaceId,
        source.vaultId,
      );
      const classification = await sourceClassification(db, request.params.id);
      const proposal = classification.proposal;
      if (proposal?.labels.some((label) => label.evidence))
        proposal.labels = withEvidencePages(
          proposal.labels,
          await latestSourceRendering(db, request.params.id),
        );
      return {
        sourceId: request.params.id,
        profile: {
          profileId: profile.profile.profileId,
          profileHash: profile.profileHash,
          kinds: Object.keys(profile.profile.knowledgeKinds).sort(),
        },
        ...classification,
      };
    },
  );

  app.post<{ Params: { id: string }; Body: unknown }>(
    "/v1/sources/:id/classification-decision",
    { preHandler: requirePermission("knowledge:curate") },
    async (request, reply) => {
      const parsed = Decision.safeParse(request.body);
      if (!parsed.success)
        return reply
          .code(400)
          .send({ code: "INVALID_CLASSIFICATION_DECISION" });
      const source = await readableSource(
        db,
        request,
        request.params.id,
        "knowledge:curate",
      );
      const actor = actorOf(request)!;
      if (
        !source ||
        !actor.memberships.some(
          (membership) =>
            membership.spaceId === source.spaceId &&
            membership.pathPrefix === null,
        )
      )
        return reply.code(404).send({ code: "SOURCE_NOT_FOUND" });
      const profile = await vaultProfileContext(
        db,
        source.spaceId,
        source.vaultId,
      );
      const declared = new Set(Object.keys(profile.profile.knowledgeKinds));
      const unknown = parsed.data.kinds.filter((kind) => !declared.has(kind));
      if (unknown.length)
        return reply
          .code(400)
          .send({ code: "KIND_NOT_IN_PROFILE", kinds: unknown });
      const kinds = [...new Set(parsed.data.kinds)].sort();
      await setClassificationDecision(db, {
        sourceId: request.params.id,
        kinds,
        note: parsed.data.note,
        actorId: actor.id,
      });
      await audit(
        db,
        request,
        "source.classification.decide",
        "source",
        request.params.id,
        { vaultId: source.vaultId, kinds },
        source.spaceId,
      );
      return { sourceId: request.params.id, kinds, note: parsed.data.note };
    },
  );
}
