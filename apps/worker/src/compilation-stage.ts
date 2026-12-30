import {
  pagesDrawn,
  pagesToRead,
  requestPageReadings,
  type PageReadingMetadata,
} from "./page-reading.js";
import {
  requestImageReading,
  type ImageReadingMetadata,
} from "./image-reading.js";
import {
  CompilationPlan,
  createKnowledgeCompilerRouteCandidates,
  defaultCompilerKnowledgeProfileContext,
  knowledgeCompilerProviderFailureCode,
  durableCompilerKnowledgeProfileContext,
  routeKnowledgeCompilerCandidates,
  type CompilerKnowledgeProfileContext,
  type ConfiguredKnowledgeCompiler,
  type KnowledgeCompilerRouteCandidate,
  type KnowledgeCompilerRouteDecision,
  type KnowledgeCompilerResult,
} from "@akp/compiler";
import {
  ModelResidency,
  StructuralLocator,
  mostRestrictiveModelResidency,
  type DocumentArtifact,
  type ModelResidency as ModelResidencyValue,
  type TrustTier,
} from "@akp/contracts";
import { OpenTelemetryBridge, withSpan } from "@akp/observability";
import {
  decidedSourceKinds,
  resolveAuthorizedVaultScope,
  type Postgres,
} from "@akp/postgres";
import {
  assertFaithfulSourceMarkdown,
  renderDocumentArtifactDraft,
  type FaithfulSourceMarkdown,
} from "./document-artifact.js";
import {
  proposeEntityRelations,
  type RelationExtractionMetadata,
} from "./relation-extraction.js";
import { proposeVersionSupersession } from "./version-supersession.js";
import { assertEvidenceFragmentIntegrity } from "./evidence-fragment.js";
import {
  executePreparedGroundedKnowledgeCompilation,
  prepareGroundedKnowledgeCompilation,
  sourceCompilerKnowledgeKinds,
} from "./knowledge-compilation.js";

const modelRouteTelemetry = new OpenTelemetryBridge();

interface EvidenceRow {
  id: string;
  locator: unknown;
  content_hash: string;
  excerpt: string | null;
  review_status?: string | null;
}

interface VaultRow {
  schema_profile: Record<string, unknown>;
  current_revision: string | null;
  active_profile_revision_id?: string | null;
  profile_revision_id?: string | null;
  profile_hash?: string | null;
  canonical_profile?: string | null;
}

interface PriorSourceRow {
  id: string;
  path: string;
  external_id: string | null;
  current_revision: string;
}

interface ModelResidencyRow {
  organization_model_residency: string;
  space_model_residency: string;
  source_model_residency: string;
  source_model_cost_policy?: string | null;
}

interface CompilerRoutingBoundary {
  effectiveResidency: ModelResidencyValue;
  organizationResidency: ModelResidencyValue;
  spaceResidency: ModelResidencyValue;
  sourceResidency: ModelResidencyValue;
  profileResidency: ModelResidencyValue;
  /** The source's own cost policy; NO_PAID binds every model stage. */
  sourceCostPolicy: "NO_PAID" | "PAID_ALLOWED";
  structuredOutputRequired: boolean;
}

export interface CompilationStageInput {
  spaceId: string;
  vaultId: string | null;
  sourceId: string;
  sourceArtifactId: string;
  evidenceId: string;
  sha256: string;
  title: string;
  mediaType: string;
  extractor: string;
  extractorVersion: string;
  artifact: DocumentArtifact;
  sourceMarkdown: FaithfulSourceMarkdown;
  vectorEnabled: boolean;
  requesterId?: string | null;
}

export interface CompilationStageMetadata {
  mode: "GENERATIVE" | "SOURCE_SUMMARY_FALLBACK";
  sourceMarkdownHash: string;
  sourceMarkdownRendererVersion: string;
  provider?: ConfiguredKnowledgeCompiler["descriptor"];
  modelRoute?: {
    role: "KNOWLEDGE_COMPILE";
    requiredResidency: ModelResidencyValue;
    boundaries: {
      organization: ModelResidencyValue;
      space: ModelResidencyValue;
      source: ModelResidencyValue;
      profile: ModelResidencyValue;
    };
    structuredOutputRequired: boolean;
    costPolicy?: "NO_PAID" | "PAID_ALLOWED";
    selected?: ConfiguredKnowledgeCompiler["descriptor"];
    rejected: KnowledgeCompilerRouteDecision["rejected"];
    attempts: Array<{
      candidate: ConfiguredKnowledgeCompiler["descriptor"];
      outcome: "SUCCEEDED" | "FAILED";
      errorCode?: string;
    }>;
    degraded: boolean;
  };
  /**
   * Present when a reviewer decided this source revision's kinds: the decided
   * kinds and the profile kinds the compiler was allowed to propose.
   */
  classification?: {
    decidedKinds: string[];
    allowedKnowledgeKinds: string[];
  };
  retrievalChannels?: string[];
  retrievalWarnings?: string[];
  identity?: unknown;
  warnings?: string[];
  /** Present when the space assigned a relation extraction model. */
  relationExtraction?: RelationExtractionMetadata;
  imageReading?: ImageReadingMetadata;
  pageReading?: PageReadingMetadata;
  knowledgeCandidateCount?: number;
  contradictionCount?: number;
  compilerResult?: KnowledgeCompilerResult;
  reason?: string;
  /** When each task's model was last taken into account; see late-models. */
  choiceSeen?: Record<string, string>;
}

export interface CompilationStageOutput {
  plan: CompilationPlan;
  metadata: CompilationStageMetadata;
}

function resolveCompilerProfileFromVault(
  row: VaultRow,
): CompilerKnowledgeProfileContext {
  if (!row.active_profile_revision_id) {
    return defaultCompilerKnowledgeProfileContext();
  }
  if (
    !row.profile_revision_id ||
    row.profile_revision_id !== row.active_profile_revision_id ||
    !row.profile_hash ||
    !row.canonical_profile
  ) {
    throw new Error("ACTIVE_KNOWLEDGE_PROFILE_BINDING_INVALID");
  }
  let profile: unknown;
  try {
    profile = JSON.parse(row.canonical_profile);
  } catch {
    throw new Error("ACTIVE_KNOWLEDGE_PROFILE_CANONICAL_INVALID");
  }
  return durableCompilerKnowledgeProfileContext({
    revisionId: row.profile_revision_id,
    profileHash: row.profile_hash,
    profile,
  });
}

/** The vault's active knowledge profile, or the default when unbound. */
export async function loadVaultKnowledgeProfile(
  db: Postgres,
  spaceId: string,
  vaultId: string,
): Promise<CompilerKnowledgeProfileContext> {
  return (await loadVaultContext(db, spaceId, vaultId)).knowledgeProfile;
}

async function loadVaultContext(
  db: Postgres,
  spaceId: string,
  vaultId: string | null,
): Promise<{
  schemaProfile: Record<string, unknown>;
  corpusRevision: string;
  knowledgeProfile: CompilerKnowledgeProfileContext;
}> {
  if (!vaultId) {
    return {
      schemaProfile: {},
      corpusRevision: "managed:initial",
      knowledgeProfile: defaultCompilerKnowledgeProfileContext(),
    };
  }
  const result = await db.pool.query<VaultRow>(
    `
    select v.schema_profile,v.current_revision,
           v.active_knowledge_profile_revision_id active_profile_revision_id,
           p.id profile_revision_id,p.profile_hash,p.canonical_profile
      from vaults v
      left join knowledge_profile_revisions p
        on p.id=v.active_knowledge_profile_revision_id
       and p.space_id=v.space_id and p.vault_id=v.id and p.status='ACTIVE'
     where v.id=$1 and v.space_id=$2 and v.enabled
     limit 1
    `,
    [vaultId, spaceId],
  );
  const row = result.rows[0];
  if (!row) throw new Error("COMPILER_VAULT_NOT_FOUND");
  return {
    schemaProfile: row.schema_profile ?? {},
    corpusRevision: row.current_revision ?? "managed:initial",
    knowledgeProfile: resolveCompilerProfileFromVault(row),
  };
}

async function loadCompilerRoutingBoundary(
  db: Postgres,
  input: CompilationStageInput,
  profile: CompilerKnowledgeProfileContext,
): Promise<CompilerRoutingBoundary> {
  const result = await db.pool.query<ModelResidencyRow>(
    `
    select o.model_residency organization_model_residency,
           s.model_residency space_model_residency,
           src.model_residency source_model_residency,
           src.model_cost_policy source_model_cost_policy
      from spaces s
      join organizations o on o.id=s.organization_id
      join sources src on src.space_id=s.id
     where s.id=$1 and src.id=$2
       and (($3::uuid is null and src.vault_id is null) or src.vault_id=$3::uuid)
     limit 1
    `,
    [input.spaceId, input.sourceId, input.vaultId],
  );
  const row = result.rows[0];
  if (!row) throw new Error("COMPILER_SOURCE_RESIDENCY_NOT_FOUND");

  const organizationResidency = ModelResidency.parse(
    row.organization_model_residency,
  );
  const spaceResidency = ModelResidency.parse(row.space_model_residency);
  const sourceResidency = ModelResidency.parse(row.source_model_residency);
  const profileConstraint = profile.profile.modelRoleConstraints.find(
    (constraint) => constraint.role === "KNOWLEDGE_COMPILE",
  );
  const profileResidency = profileConstraint?.residency ?? "EXTERNAL_ALLOWED";

  return {
    organizationResidency,
    spaceResidency,
    sourceResidency,
    profileResidency,
    sourceCostPolicy:
      row.source_model_cost_policy === "NO_PAID" ? "NO_PAID" : "PAID_ALLOWED",
    effectiveResidency: mostRestrictiveModelResidency(
      sourceResidency,
      organizationResidency,
      spaceResidency,
      profileResidency,
    ),
    structuredOutputRequired:
      profileConstraint?.structuredOutputRequired ?? false,
  };
}

function modelRouteMetadata(
  boundary: CompilerRoutingBoundary,
  decision: KnowledgeCompilerRouteDecision,
): NonNullable<CompilationStageMetadata["modelRoute"]> {
  return {
    role: "KNOWLEDGE_COMPILE",
    requiredResidency: boundary.effectiveResidency,
    boundaries: {
      organization: boundary.organizationResidency,
      space: boundary.spaceResidency,
      source: boundary.sourceResidency,
      profile: boundary.profileResidency,
    },
    structuredOutputRequired: boundary.structuredOutputRequired,
    costPolicy: boundary.sourceCostPolicy,
    ...(decision.selected ? { selected: decision.selected.descriptor } : {}),
    rejected: decision.rejected,
    attempts: [],
    degraded: false,
  };
}

export function modelProviderMetricAttributes(
  candidate: KnowledgeCompilerRouteCandidate,
  status: "success" | "failure",
  fallbackUsed: boolean,
): Record<string, string> {
  return {
    role: candidate.descriptor.role,
    provider: candidate.descriptor.provider,
    model: candidate.descriptor.model,
    status,
    fallback_used: String(fallbackUsed),
  };
}

function assertCompilerProfileBindingUnchanged(
  before: CompilerKnowledgeProfileContext,
  after: CompilerKnowledgeProfileContext,
): void {
  if (
    before.source !== after.source ||
    before.revisionId !== after.revisionId ||
    before.profileHash !== after.profileHash
  ) {
    throw new Error("CONTEXT_REVISION_CHANGED");
  }
}

function evidenceTrustFromStatus(
  status: string | null | undefined,
): TrustTier | undefined {
  switch (status) {
    case "HUMAN_REVIEWED":
      return "HUMAN_REVIEWED";
    case "ATTESTED":
      return "ATTESTED";
    case "PENDING":
    case "UNVERIFIED":
      return "UNVERIFIED";
    default:
      return undefined;
  }
}

async function loadEvidence(
  db: Postgres,
  input: CompilationStageInput & { vaultId: string },
): Promise<{
  id: string;
  sourceArtifactId: string;
  locator: ReturnType<typeof StructuralLocator.parse>;
  excerpt: string;
  excerptHash: string;
}> {
  const result = await db.pool.query<EvidenceRow>(
    `
    select id,locator,content_hash,excerpt,review_status
      from evidence
     where id=$1 and space_id=$2 and vault_id=$3
       and source_id=$4 and artifact_id=$5
     limit 1
    `,
    [
      input.evidenceId,
      input.spaceId,
      input.vaultId,
      input.sourceId,
      input.sourceArtifactId,
    ],
  );
  const row = result.rows[0];
  if (!row) throw new Error("COMPILER_EVIDENCE_NOT_FOUND");
  if (!row.excerpt?.trim())
    throw new Error("COMPILER_EVIDENCE_EXCERPT_REQUIRED");
  if (!/^[a-f0-9]{64}$/.test(row.content_hash)) {
    throw new Error("COMPILER_EVIDENCE_HASH_INVALID");
  }
  const locator = StructuralLocator.parse(row.locator);
  assertEvidenceFragmentIntegrity(input.artifact, {
    locator,
    excerpt: row.excerpt,
    excerptHash: row.content_hash,
  });
  const trust = evidenceTrustFromStatus(row.review_status);
  return {
    id: row.id,
    sourceArtifactId: input.sourceArtifactId,
    locator,
    excerpt: row.excerpt,
    excerptHash: row.content_hash,
    ...(trust ? { trust } : {}),
  };
}

async function loadRetrievalPathPrefix(
  db: Postgres,
  input: CompilationStageInput,
): Promise<string | null> {
  if (!input.vaultId || !input.requesterId) return null;
  const scope = await resolveAuthorizedVaultScope(db, {
    userId: input.requesterId,
    spaceId: input.spaceId,
    vaultId: input.vaultId,
    permission: "knowledge:read",
    federated: false,
  });
  const access = scope.accessByVault[input.vaultId];
  if (!access) throw new Error("COMPILER_REQUESTER_SCOPE_DENIED");
  return access.pathPrefix;
}

async function validateCompilationPlan(
  plan: CompilationPlan,
  mode: CompilationStageMetadata["mode"],
): Promise<CompilationPlan> {
  return withSpan("compile.validate", { "akp.compiler.mode": mode }, async () =>
    CompilationPlan.parse(plan),
  );
}

async function sourceSummaryFallback(
  db: Postgres,
  input: CompilationStageInput,
  corpusRevision: string,
  pathPrefix: string | null,
): Promise<CompilationPlan> {
  const priorSource = await db.pool.query<PriorSourceRow>(
    `
    select id,path,external_id,current_revision
      from knowledge_documents
     where space_id=$1
       and (($2::uuid is null and vault_id is null) or vault_id=$2::uuid)
       and (frontmatter->>'source_id'=$3 or frontmatter->>'source_sha256'=$4)
       and ($5::text is null or path=$5 or path like $5 || '/%')
       and lifecycle in ('ACTIVE','DISPUTED')
     order by updated_at desc
     limit 1
    `,
    [input.spaceId, input.vaultId, input.sourceId, input.sha256, pathPrefix],
  );
  const prior = priorSource.rows[0];
  const externalId = `SRC-INGEST-${input.sha256.slice(0, 12).toUpperCase()}`;
  const relativePath = prior?.path
    ? String(prior.path).replace(/^managed\//, "")
    : `10-sources/ingested/source-${input.sha256.slice(0, 16)}.md`;
  const content = renderDocumentArtifactDraft({
    externalId,
    title: input.title,
    sourceId: input.sourceId,
    sourceArtifactId: input.sourceArtifactId,
    sha256: input.sha256,
    mediaType: input.mediaType,
    extractor: input.extractor,
    extractorVersion: input.extractorVersion,
    sourceMarkdown: input.sourceMarkdown,
  });
  return CompilationPlan.parse({
    sourceId: input.sourceId,
    corpusRevision,
    disposition: prior ? "UPDATE" : "NEW",
    summary:
      "Create a provenance-preserving machine draft; no semantic compilation occurred and no claim is activated.",
    proposedChanges: [
      {
        path: relativePath,
        operation: prior ? "UPDATE" : "CREATE",
        content,
        reasons: [
          "Generative compilation did not run under the effective model-routing policy; preserve the immutable source as an inspectable review draft.",
        ],
        evidenceIds: [input.evidenceId],
      },
    ],
    impactedDocumentIds: prior ? [String(prior.id)] : [],
    conflicts: [],
    probes: [
      {
        question:
          "Does the fallback draft retain immutable provenance and explicit review uncertainty?",
        criticality: "CRITICAL",
        evidenceIds: [input.evidenceId],
      },
    ],
  });
}

export async function buildCompilationStage(
  db: Postgres,
  input: CompilationStageInput,
  candidates?: KnowledgeCompilerRouteCandidate[] | null,
): Promise<CompilationStageOutput> {
  assertFaithfulSourceMarkdown(input.artifact, input.sourceMarkdown);
  const vault = await loadVaultContext(db, input.spaceId, input.vaultId);
  const boundary = await loadCompilerRoutingBoundary(
    db,
    input,
    vault.knowledgeProfile,
  );
  const routeCandidates =
    candidates === null
      ? []
      : (candidates ?? createKnowledgeCompilerRouteCandidates(process.env));
  const decision = routeKnowledgeCompilerCandidates(routeCandidates, {
    dataResidency: boundary.effectiveResidency,
    structuredOutputRequired: boundary.structuredOutputRequired,
    costPolicy: boundary.sourceCostPolicy,
  });
  const routeMetadata = modelRouteMetadata(boundary, decision);
  modelRouteTelemetry.counter("model_route_decisions_total", 1, {
    role: "KNOWLEDGE_COMPILE",
    residency: boundary.effectiveResidency,
    outcome: decision.selected ? "selected" : "no_candidate",
  });
  for (const rejection of decision.rejected) {
    modelRouteTelemetry.counter("model_route_rejections_total", 1, {
      role: "KNOWLEDGE_COMPILE",
      reason: rejection.reason,
    });
  }
  const pathPrefix = await loadRetrievalPathPrefix(db, input);
  const relationInput = {
    spaceId: input.spaceId,
    vaultId: input.vaultId,
    sourceId: input.sourceId,
    title: input.title,
    sourceText: input.sourceMarkdown.content,
    residency: mostRestrictiveModelResidency(
      boundary.organizationResidency,
      boundary.spaceResidency,
      boundary.sourceResidency,
    ),
    costPolicy: boundary.sourceCostPolicy,
  };
  const imageReading = await requestImageReading(db, {
    ...relationInput,
    mediaType: input.mediaType,
  });
  const pageReading = await requestPageReadings(db, {
    ...relationInput,
    mediaType: input.mediaType,
    pages: pagesToRead(input.artifact, await pagesDrawn(db, input.sourceId)),
  });
  const fallback = (
    reason: string,
    classification?: CompilationStageMetadata["classification"],
  ): Promise<CompilationStageOutput> =>
    withSpan(
      "compile.plan",
      {
        "akp.compiler.mode": "SOURCE_SUMMARY_FALLBACK",
        "akp.vector.enabled": input.vectorEnabled,
      },
      async () => {
        const plan = await sourceSummaryFallback(
          db,
          input,
          vault.corpusRevision,
          pathPrefix,
        );
        const proposed = await proposeEntityRelations(
          db,
          relationInput,
          await proposeVersionSupersession(db, input, pathPrefix, plan),
        );
        return {
          plan: await validateCompilationPlan(
            proposed.plan,
            "SOURCE_SUMMARY_FALLBACK",
          ),
          metadata: {
            mode: "SOURCE_SUMMARY_FALLBACK",
            ...(proposed.metadata
              ? { relationExtraction: proposed.metadata }
              : {}),
            ...(imageReading ? { imageReading } : {}),
            ...(pageReading ? { pageReading } : {}),
            sourceMarkdownHash: input.sourceMarkdown.sha256,
            sourceMarkdownRendererVersion: input.sourceMarkdown.rendererVersion,
            modelRoute: routeMetadata,
            ...(classification ? { classification } : {}),
            reason,
          },
        };
      },
    );
  if (!decision.selected) {
    return fallback(
      routeCandidates.length === 0
        ? "GENERIC_COMPILER_DISABLED_OR_UNCONFIGURED"
        : "MODEL_ROUTE_NO_COMPATIBLE_CANDIDATE",
    );
  }
  const vaultId = input.vaultId;
  if (!vaultId) throw new Error("KNOWLEDGE_COMPILER_VAULT_REQUIRED");

  // Only a reviewer's decision for this revision narrows the kinds the
  // compiler may propose; a machine proposal never does (ADR 0005 D3).
  const decidedKinds = await decidedSourceKinds(db, {
    spaceId: input.spaceId,
    sourceId: input.sourceId,
    sourceHash: input.sha256,
  });
  const classification: CompilationStageMetadata["classification"] =
    decidedKinds === null
      ? undefined
      : {
          decidedKinds,
          allowedKnowledgeKinds: sourceCompilerKnowledgeKinds(
            vault.knowledgeProfile.profile,
            decidedKinds,
          ),
        };
  if (classification && !classification.allowedKnowledgeKinds.length) {
    return fallback(
      "CLASSIFICATION_DECISION_ALLOWS_NO_PROFILE_KIND",
      classification,
    );
  }
  const evidence = await loadEvidence(db, {
    ...input,
    vaultId,
  });
  const prepared = await prepareGroundedKnowledgeCompilation(db, {
    source: {
      sourceId: input.sourceId,
      sourceArtifactId: input.sourceArtifactId,
      sha256: input.sha256,
      title: input.title,
      mediaType: input.mediaType,
    },
    documentArtifact: input.artifact,
    evidence: [evidence],
    knowledgeProfile: vault.knowledgeProfile,
    schemaProfile: vault.schemaProfile,
    corpusRevision: vault.corpusRevision,
    spaceId: input.spaceId,
    vaultId,
    pathPrefix,
    vectorEnabled: input.vectorEnabled,
    decidedKinds,
  });

  let compiled:
    | Awaited<ReturnType<typeof executePreparedGroundedKnowledgeCompilation>>
    | undefined;
  let lastProviderError: unknown;
  for (const [index, candidate] of decision.eligible.entries()) {
    const attemptStartedAt = performance.now();
    try {
      const configured = candidate.createConfigured();
      compiled = await withSpan(
        "compile.plan",
        {
          "akp.compiler.mode": "GENERATIVE",
          "akp.vector.enabled": input.vectorEnabled,
          "akp.compiler.degraded": index > 0,
        },
        () => executePreparedGroundedKnowledgeCompilation(configured, prepared),
      );
      routeMetadata.selected = candidate.descriptor;
      routeMetadata.degraded = index > 0;
      routeMetadata.attempts.push({
        candidate: candidate.descriptor,
        outcome: "SUCCEEDED",
      });
      const successAttributes = modelProviderMetricAttributes(
        candidate,
        "success",
        index > 0,
      );
      modelRouteTelemetry.counter(
        "model_provider_attempts_total",
        1,
        successAttributes,
      );
      modelRouteTelemetry.histogram(
        "model_provider_attempt_latency_ms",
        Math.max(0, performance.now() - attemptStartedAt),
        successAttributes,
      );
      break;
    } catch (error) {
      const errorCode = knowledgeCompilerProviderFailureCode(error);
      routeMetadata.attempts.push({
        candidate: candidate.descriptor,
        outcome: "FAILED",
        ...(errorCode ? { errorCode } : {}),
      });
      const failureAttributes = modelProviderMetricAttributes(
        candidate,
        "failure",
        index > 0,
      );
      modelRouteTelemetry.counter(
        "model_provider_attempts_total",
        1,
        failureAttributes,
      );
      modelRouteTelemetry.histogram(
        "model_provider_attempt_latency_ms",
        Math.max(0, performance.now() - attemptStartedAt),
        failureAttributes,
      );
      lastProviderError = error;
      const hasCompatibleFallback = index + 1 < decision.eligible.length;
      if (
        !errorCode ||
        candidate.policy.degradationSafe !== true ||
        !hasCompatibleFallback
      ) {
        throw error;
      }
      modelRouteTelemetry.counter("model_failovers_total", 1, {
        role: "KNOWLEDGE_COMPILE",
        residency: boundary.effectiveResidency,
      });
    }
  }
  if (!compiled) {
    throw lastProviderError instanceof Error
      ? lastProviderError
      : new Error("COMPILER_PROVIDER_FAILED");
  }
  const currentVault = await loadVaultContext(db, input.spaceId, vaultId);
  assertCompilerProfileBindingUnchanged(
    vault.knowledgeProfile,
    currentVault.knowledgeProfile,
  );
  const proposed = await proposeEntityRelations(
    db,
    relationInput,
    await proposeVersionSupersession(db, input, pathPrefix, compiled.plan),
  );
  return {
    plan: await validateCompilationPlan(proposed.plan, "GENERATIVE"),
    metadata: {
      mode: "GENERATIVE",
      ...(proposed.metadata ? { relationExtraction: proposed.metadata } : {}),
      ...(imageReading ? { imageReading } : {}),
      ...(pageReading ? { pageReading } : {}),
      sourceMarkdownHash: input.sourceMarkdown.sha256,
      sourceMarkdownRendererVersion: input.sourceMarkdown.rendererVersion,
      provider: compiled.provider,
      modelRoute: routeMetadata,
      ...(classification ? { classification } : {}),
      retrievalChannels: compiled.retrievalChannels,
      retrievalWarnings: compiled.retrievalWarnings,
      identity: compiled.result.identity,
      warnings: compiled.result.warnings,
      knowledgeCandidateCount: compiled.result.knowledgeCandidates.length,
      contradictionCount: compiled.result.contradictions.length,
      compilerResult: compiled.result,
    },
  };
}
