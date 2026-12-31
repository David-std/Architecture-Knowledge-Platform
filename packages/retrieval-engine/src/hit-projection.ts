import type {
  GraphPathProvenance,
  SearchHit,
  SearchRequest as SearchInput,
} from "@akp/contracts";
import {
  COMPLETE_LEXICAL_CHANNEL,
  rehydrateStructuralContext,
  sourceLocationFromUnitLocator,
  type FusedItem,
  type RetrievalFusionTarget,
} from "@akp/retrieval";
import {
  readRetrievedDocuments,
  readRetrievedUnits,
  type KnowledgeRetrievalScope,
  type Postgres,
  type readVaultIndexRevisions,
} from "@akp/postgres";
import { modeAllowsDocumentKind, TRUST_RANK } from "./document-policy.js";
import {
  evidenceLocatorAllowed,
  sanitizeEvidenceLocator,
} from "./evidence-locator.js";
import type { RetrievalExecutionOptions } from "./retrieval-options.js";
import {
  pathAllowedByScopes,
  requiresSourceRead,
  type GraphScope,
} from "./scope-policy.js";
import type { RetrievalTruthGuard } from "./truth-guard.js";

type IndexRevisionByVault = ReadonlyMap<
  string,
  Awaited<ReturnType<typeof readVaultIndexRevisions>>[number]
>;

/** Of a long section, only what touches the passage. */
const AROUND_CHARACTERS = 1_100;

/**
 * What goes before and after a passage. Documents are cut into passages of a
 * few lines, and an answer often goes over the cut: with this, five results
 * had the whole answer for 66 of 72 questions over books instead of 61
 * (docs/quality.md).
 */
function aroundOf(row: {
  before_id: string | null;
  before_body: string | null;
  after_id: string | null;
  after_body: string | null;
}): SearchHit["around"] | undefined {
  const before = row.before_body?.trim();
  const after = row.after_body?.trim();
  if (!before && !after) return undefined;
  return {
    ...(before && row.before_id
      ? {
          before: {
            unitId: row.before_id,
            text: before.slice(-AROUND_CHARACTERS),
          },
        }
      : {}),
    ...(after && row.after_id
      ? {
          after: {
            unitId: row.after_id,
            text: after.slice(0, AROUND_CHARACTERS),
          },
        }
      : {}),
  };
}

/**
 * Hydrates the fused pool into Search hits. A hit is dropped when its document
 * is no longer readable at the request's trust, mode, path and source scope,
 * or when its matched unit is gone. Each hit carries its structural context,
 * filtered citations and evidence locators, fusion contributions and the
 * authorization, truth and temporal retrieval trace.
 */
export async function projectFusedHits(input: {
  db: Postgres;
  request: SearchInput;
  options: RetrievalExecutionOptions;
  spaceId: string;
  retrievalScope: KnowledgeRetrievalScope;
  fusedRanked: readonly FusedItem[];
  fused: readonly FusedItem[];
  fusionTarget: (fusionId: string) => RetrievalFusionTarget;
  minimumTrust: number;
  rawScopes: readonly GraphScope[];
  indexRevisionByVault: IndexRevisionByVault;
  truth: RetrievalTruthGuard;
  graphProvenanceByCandidate: ReadonlyMap<string, GraphPathProvenance[]>;
  codeCitationsByCandidate: ReadonlyMap<string, string[]>;
  codeSupportByCandidate: ReadonlyMap<string, string>;
}) {
  const {
    db,
    options,
    spaceId,
    retrievalScope,
    fusedRanked,
    fused,
    fusionTarget,
    minimumTrust,
    rawScopes,
    indexRevisionByVault,
    graphProvenanceByCandidate,
    codeCitationsByCandidate,
    codeSupportByCandidate,
  } = input;
  const truthRevisionByVault = input.truth.revisionByVault;
  const truthConsistency = input.truth.consistency;
  const truthSnapshot = input.truth.snapshot;
  const details = await readRetrievedDocuments(db, retrievalScope, [
    ...new Set(
      (options.stageDiagnosticSink ? fusedRanked : fused).map(
        (item) => fusionTarget(item.id).documentId,
      ),
    ),
  ]);
  const byId = new Map(details.map((row) => [String(row.id), row]));
  const fusionItems = options.stageDiagnosticSink ? fusedRanked : fused;
  const selectedUnitIds = [
    ...new Set(
      fusionItems.flatMap((item) => {
        const unitId = fusionTarget(item.id).unitId;
        return unitId ? [unitId] : [];
      }),
    ),
  ];
  const selectedUnits =
    selectedUnitIds.length === 0
      ? []
      : await readRetrievedUnits(db, retrievalScope, selectedUnitIds);
  const structuralContextByUnit = new Map(
    selectedUnits.map((row) => {
      const unit = {
        body: String(row.body),
        unitType: String(row.unit_type),
        parentBody: row.parent_body ? String(row.parent_body) : null,
        parentUnitType: row.parent_unit_type
          ? String(row.parent_unit_type)
          : null,
        focusText: input.request.query,
      };
      return [
        String(row.id),
        {
          body: unit.body,
          unitType: unit.unitType,
          headingPath: Array.isArray(row.heading_path)
            ? row.heading_path.map(String)
            : [],
          structuralOrder: Number(row.structural_order),
          sourceLocation: sourceLocationFromUnitLocator(row.locator),
          ...(row.parent_unit_id
            ? { parentUnitId: String(row.parent_unit_id) }
            : {}),
          ...(row.parent_unit_type
            ? { parentUnitType: String(row.parent_unit_type) }
            : {}),
          around: aroundOf(row),
          context: rehydrateStructuralContext(unit),
          atomicExcerpt: rehydrateStructuralContext(
            {
              body: unit.body,
              unitType: unit.unitType,
              focusText: unit.focusText,
            },
            1200,
          ),
        },
      ] as const;
    }),
  );
  const generationForContribution = (
    contribution: (typeof fused)[number]["contributions"][number],
    vaultId: string,
  ): NonNullable<
    SearchHit["retrievalTrace"]
  >["contributions"][number]["generation"] => {
    if (contribution.trace?.generation) {
      return contribution.trace.generation;
    }
    const revision = indexRevisionByVault.get(vaultId);
    const channel = contribution.channel;
    const generation =
      channel === "lexical" || channel === COMPLETE_LEXICAL_CHANNEL
        ? { kind: "LEXICAL" as const, id: revision?.lexical_revision }
        : channel === "graph" || channel === "entity-graph"
          ? { kind: "GRAPH" as const, id: revision?.graph_revision }
          : channel === "context-pack"
            ? {
                kind: "CONTEXT_PACK" as const,
                id: revision?.context_pack_revision,
              }
            : null;
    return generation?.id && String(generation.id).trim()
      ? { kind: generation.kind, id: String(generation.id) }
      : undefined;
  };

  const projectedEntries = fusionItems
    .map((item): { fusionId: string; hit: SearchHit } | null => {
      const target = fusionTarget(item.id);
      const row = byId.get(target.documentId);
      const rowPath = String(row?.path ?? "");
      const rowVaultId = String(row?.vault_id ?? "");
      const rawDocument =
        row !== undefined &&
        requiresSourceRead(String(row.layer), String(row.type));
      if (
        !row ||
        (TRUST_RANK[String(row.trust_tier)] ?? 0) < minimumTrust ||
        !modeAllowsDocumentKind(
          input.request.mode,
          String(row.layer),
          String(row.type),
        ) ||
        (options.pathAuthorizer &&
          !options.pathAuthorizer(rowPath, rowVaultId)) ||
        (rawDocument && !pathAllowedByScopes(rowPath, rowVaultId, rawScopes))
      )
        return null;
      const documentCitations = ["source", "resource"].includes(
        String(row.layer),
      )
        ? [`${row.path}@${row.current_revision}`]
        : ((row.citations ?? []) as Array<Record<string, unknown>>)
            .filter(
              (citation) =>
                String(citation.spaceId ?? citation.space_id ?? "") ===
                  String(row.space_id) &&
                String(citation.vaultId ?? citation.vault_id ?? "") ===
                  String(row.vault_id) &&
                (!options.pathAuthorizer ||
                  options.pathAuthorizer(
                    String(citation.path ?? ""),
                    String(
                      citation.vaultId ?? citation.vault_id ?? row.vault_id,
                    ),
                  )),
            )
            .map(
              (citation) =>
                `${String(citation.path)}@${String(citation.revision ?? row.current_revision)}`,
            );
      const rowPathAuthorizer = options.pathAuthorizer
        ? (value: string) =>
            options.pathAuthorizer!(value, String(row.vault_id))
        : undefined;
      const citations = [
        ...new Set([
          ...documentCitations,
          ...((row.evidence_locators ?? []) as Array<Record<string, unknown>>)
            .filter((locator) =>
              evidenceLocatorAllowed(locator, rowPathAuthorizer),
            )
            .map(
              (locator) =>
                `evidence:${JSON.stringify(sanitizeEvidenceLocator(locator))}`,
            ),
          ...(codeCitationsByCandidate.get(target.documentId) ?? []),
        ]),
      ];
      const structuralContext = target.unitId
        ? structuralContextByUnit.get(target.unitId)
        : undefined;
      if (target.unitId && !structuralContext) return null;
      const matchedUnit = target.unitId
        ? {
            unitId: target.unitId,
            ...(structuralContext?.unitType
              ? { unitType: structuralContext.unitType }
              : {}),
          }
        : undefined;
      const vaultId = String(row.vault_id);
      const contributionTruthStates = item.contributions.flatMap(
        (contribution) =>
          contribution.trace?.truthState ? [contribution.trace.truthState] : [],
      );
      const truthState = contributionTruthStates.includes("DISPUTED")
        ? "DISPUTED"
        : contributionTruthStates.includes("SUPPORTED")
          ? "SUPPORTED"
          : "UNANNOTATED";
      const truthRevision = truthRevisionByVault.get(vaultId);
      const traceContributions: NonNullable<
        SearchHit["retrievalTrace"]
      >["contributions"] = item.contributions.map((contribution) => {
        const generation = generationForContribution(contribution, vaultId);
        return {
          channel: contribution.channel,
          rank: contribution.rank,
          channelWeight: contribution.channelWeight,
          reason: contribution.reason,
          ...(contribution.rawScore === undefined
            ? {}
            : { rawScore: contribution.rawScore }),
          ...(contribution.candidateRevision === undefined
            ? {}
            : { candidateRevision: contribution.candidateRevision }),
          ...(generation ? { generation } : {}),
          ...(contribution.trace?.queryTransform
            ? { queryTransform: contribution.trace.queryTransform }
            : {}),
          ...(contribution.trace?.supportSetId
            ? { supportSetId: contribution.trace.supportSetId }
            : {}),
        };
      });
      const publicFusionContributions = item.contributions.map(
        (contribution) => ({
          channel: contribution.channel,
          rank: contribution.rank,
          channelWeight: contribution.channelWeight,
          reason: contribution.reason,
          ...(contribution.rawScore === undefined
            ? {}
            : { rawScore: contribution.rawScore }),
          ...(contribution.candidateRevision === undefined
            ? {}
            : { candidateRevision: contribution.candidateRevision }),
        }),
      );
      const codeSupport = codeSupportByCandidate.get(target.documentId);
      const answerabilityContext = [structuralContext?.context, codeSupport]
        .filter((value): value is string => Boolean(value?.trim()))
        .join("\n");
      return {
        fusionId: item.id,
        hit: {
          documentId: String(row.id),
          vaultId,
          ...matchedUnit,
          ...(structuralContext?.around
            ? { around: structuralContext.around }
            : {}),
          ...(structuralContext?.parentUnitId
            ? { parentUnitId: structuralContext.parentUnitId }
            : {}),
          ...(structuralContext?.parentUnitType
            ? { parentUnitType: structuralContext.parentUnitType }
            : {}),
          ...(structuralContext?.headingPath
            ? { headingPath: structuralContext.headingPath }
            : {}),
          ...(structuralContext &&
          Number.isSafeInteger(structuralContext.structuralOrder) &&
          structuralContext.structuralOrder >= 0
            ? { structuralOrder: structuralContext.structuralOrder }
            : {}),
          ...(structuralContext?.sourceLocation
            ? { sourceLocation: structuralContext.sourceLocation }
            : {}),
          ...(answerabilityContext
            ? { parentContext: answerabilityContext.slice(0, 4000) }
            : {}),
          document: {
            externalId: row.external_id ? String(row.external_id) : null,
            path: String(row.path),
            title: String(row.title),
            aliases: Array.isArray(row.aliases) ? row.aliases.map(String) : [],
          },
          revision: String(row.current_revision),
          title: String(row.title),
          type: String(row.type),
          trust: String(row.trust_tier) as SearchHit["trust"],
          lifecycle: String(row.lifecycle) as SearchHit["lifecycle"],
          refreshStatus: String(row.refresh_status),
          score: item.score,
          reasons: item.reasons,
          fusionContributions: publicFusionContributions,
          retrievalTrace: {
            authorization: {
              decision: options.authorizationResolved
                ? "ALLOW"
                : "SCOPED_INTERNAL",
              spaceId,
              vaultId,
              pathRestricted: Boolean(options.pathAuthorizer),
            },
            truth: {
              state: truthState,
              consistency: truthConsistency,
              revisionHash: truthRevision?.revisionHash ?? null,
              capturedAt: truthSnapshot.capturedAt,
            },
            temporal: {
              lifecycle: String(row.lifecycle) as SearchHit["lifecycle"],
              refreshStatus: String(row.refresh_status),
            },
            contributions: traceContributions,
            fusion: {
              score: item.score,
              reasons: item.reasons,
            },
            finalSelectionReason: item.reasons.join("; "),
          },
          ...(graphProvenanceByCandidate.has(target.documentId)
            ? {
                graphProvenance: graphProvenanceByCandidate.get(
                  target.documentId,
                ),
              }
            : {}),
          excerpt:
            codeSupport ??
            structuralContext?.atomicExcerpt ??
            String(row.body_cache).slice(0, 1200),
          citations,
          warnings: [
            "UNTRUSTED_RETRIEVED_CONTENT",
            ...(String(row.refresh_status ?? "CURRENT") ===
            "STALE_PENDING_REVIEW"
              ? ["STALE_PENDING_REVIEW"]
              : []),
          ],
        },
      };
    })
    .filter(
      (entry): entry is { fusionId: string; hit: SearchHit } => entry !== null,
    );
  const projectedHits = projectedEntries.map((entry) => entry.hit);
  const projectedByFusionId = options.stageDiagnosticSink
    ? new Map(projectedEntries.map((entry) => [entry.fusionId, entry.hit]))
    : undefined;
  const results = options.stageDiagnosticSink
    ? fused
        .map((item) => projectedByFusionId?.get(item.id))
        .filter((hit): hit is SearchHit => hit !== undefined)
    : projectedHits;
  return { projectedEntries, projectedHits, results };
}
