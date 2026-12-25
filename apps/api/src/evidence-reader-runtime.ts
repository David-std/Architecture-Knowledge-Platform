/**
 * Runtime side of the Evidence Reader: building the Reader the deployment
 * configures, and the Reader one request runs with when its space chose a
 * model (EVIDENCE_READER role) or its knowledge base sets how many passages
 * the Reader reads. A Reader outside this machine never receives a passage
 * whose space or sources do not allow external processing.
 */
import {
  modelRoleResidency,
  type ModelResidency,
  type ModelRoleSetting,
  type VaultRetrievalSettings,
} from "@akp/contracts";
import {
  LayeredEvidenceAdmissionPipeline,
  OpenAICompatibleEvidenceReader,
  QueryConditionedSemanticEvidenceReader,
  ReaderEvidenceVerifier,
  type EvidenceShortlistScorer,
  type LayeredEvidenceAdmissionEvaluator,
} from "@akp/retrieval";
import {
  ResidencyBoundedAdmission,
  UnavailableReaderAdmission,
  type ReaderDocumentBoundary,
  type ReaderProcessingBoundary,
  type RequestReaderOverrides,
} from "@akp/retrieval-engine";
import type { EvidenceReaderRuntimeConfig } from "./runtime-config.js";
import { endpointAllowed } from "./model-roles.js";

/** Model endpoint of one Reader; the rest comes from the deployment config. */
export interface ReaderEndpoint {
  baseUrl: string;
  model: string;
  apiKey: string | null;
  timeoutMs: number;
}

/** The single construction path of a Reader verifier. */
export function buildReaderVerifier(
  config: EvidenceReaderRuntimeConfig,
  shortlist: EvidenceShortlistScorer,
  overrides: { endpoint?: ReaderEndpoint; readPassages?: number } = {},
): ReaderEvidenceVerifier {
  const endpoint = overrides.endpoint ?? config;
  const shortlistSize = overrides.readPassages ?? config.shortlistSize;
  return new ReaderEvidenceVerifier({
    reader: new OpenAICompatibleEvidenceReader({
      baseUrl: endpoint.baseUrl,
      model: endpoint.model,
      timeoutMs: endpoint.timeoutMs,
      maxOutputTokens: config.maxOutputTokens,
      ...(config.reasoningEffort
        ? { reasoningEffort: config.reasoningEffort }
        : {}),
      jsonResponseFormat: config.jsonResponseFormat,
      structuredResponseSchema: config.structuredResponseSchema,
      ...(endpoint.apiKey ? { apiKey: endpoint.apiKey } : {}),
    }),
    shortlist,
    shortlistSize,
    adaptiveMaxCandidates: Math.max(
      config.adaptiveMaxCandidates,
      shortlistSize,
    ),
    shortlistStrategy: config.shortlistStrategy,
    confirmQuoteSufficiency: config.confirmQuoteSufficiency,
    retryUnboundValueOnce: config.retryUnboundValueOnce,
  });
}

const LOOPBACK =
  /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/iu;

/** Where the deployment Reader processes text, judged by its endpoint. */
export function deploymentReaderBoundary(
  config: Pick<EvidenceReaderRuntimeConfig, "baseUrl">,
): ReaderProcessingBoundary {
  return LOOPBACK.test(config.baseUrl)
    ? { residency: "LOCAL_ONLY", paid: false }
    : { residency: "EXTERNAL_ALLOWED", paid: true };
}

/** The endpoint a space's EVIDENCE_READER choice runs, or null if it cannot. */
export function spaceReaderEndpoint(
  setting: ModelRoleSetting,
  deployment: Pick<EvidenceReaderRuntimeConfig, "timeoutMs">,
  allowedEndpoints: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): ReaderEndpoint | null {
  if (setting.providerKind === "OLLAMA_LOCAL")
    return {
      // The Reader client appends /v1/chat/completions.
      baseUrl: setting.baseUrl,
      model: setting.model,
      apiKey: null,
      timeoutMs: setting.timeoutMs ?? deployment.timeoutMs,
    };
  if (setting.providerKind !== "OPENAI_COMPATIBLE") return null;
  const apiKey = env[setting.credentialEnv]?.trim();
  if (!endpointAllowed(setting, allowedEndpoints) || !apiKey) return null;
  return {
    baseUrl: setting.baseUrl,
    model: setting.model,
    apiKey,
    timeoutMs: setting.timeoutMs ?? deployment.timeoutMs,
  };
}

export interface RequestReaderResolverOptions {
  config: EvidenceReaderRuntimeConfig;
  shortlist: EvidenceShortlistScorer;
  admissionTimeoutMs: number;
  /** The deployment Reader's admission, reused for its default budget. */
  deploymentPipeline: LayeredEvidenceAdmissionEvaluator;
  allowedEndpoints: readonly string[];
  /** The variables of the server with the keys pasted in the space opened. */
  credentials?: (
    spaceId: string,
    names: readonly string[],
  ) => Promise<NodeJS.ProcessEnv>;
  loadReaderRole: (spaceId: string) => Promise<ModelRoleSetting | undefined>;
  spaceResidency: (spaceId: string) => Promise<ModelResidency | null>;
  documentBoundaries: (
    documentIds: readonly string[],
  ) => Promise<ReadonlyMap<string, ReaderDocumentBoundary>>;
}

/**
 * Resolves the LAYERED admission one request runs with. The deployment
 * Reader is kept when the space chose none, the knowledge base keeps the
 * deployment read budget and the Reader is local. Otherwise a Reader for the
 * space's model and read budget is built once and cached, and a Reader that
 * is not local reads only passages the space and sources allow. A Reader
 * under test (`readerRole`) replaces the space's choice for one request and
 * is bounded the same way. A chosen
 * Reader that cannot run here (credential missing, endpoint not allowed,
 * space residency) admits nothing rather than silently using another model.
 */
export function createRequestReaderResolver(
  options: RequestReaderResolverOptions,
): (input: {
  spaceId: string;
  reader: VaultRetrievalSettings["reader"];
  readerRole?: ModelRoleSetting;
}) => Promise<RequestReaderOverrides> {
  const pipelines = new Map<string, LayeredEvidenceAdmissionEvaluator>();
  const pipelineFor = (
    endpoint: ReaderEndpoint,
    readPassages: number,
    cache: boolean,
  ) => {
    const key = JSON.stringify([
      endpoint.baseUrl,
      endpoint.model,
      endpoint.apiKey,
      endpoint.timeoutMs,
      readPassages,
    ]);
    let pipeline = pipelines.get(key);
    if (!pipeline) {
      pipeline = new LayeredEvidenceAdmissionPipeline({
        semanticReader: new QueryConditionedSemanticEvidenceReader({
          verifier: buildReaderVerifier(options.config, options.shortlist, {
            endpoint,
            readPassages,
          }),
          timeoutMs: options.admissionTimeoutMs,
        }),
      });
      if (cache) pipelines.set(key, pipeline);
    }
    return pipeline;
  };
  return async ({ spaceId, reader, readerRole }) => {
    const readPassages = reader?.readPassages ?? options.config.shortlistSize;
    const choice = readerRole ?? (await options.loadReaderRole(spaceId));
    let endpoint: ReaderEndpoint;
    let boundary: ReaderProcessingBoundary;
    if (choice) {
      const resolved = spaceReaderEndpoint(
        choice,
        options.config,
        options.allowedEndpoints,
        "credentialEnv" in choice
          ? await options.credentials?.(spaceId, [choice.credentialEnv])
          : undefined,
      );
      if (!resolved)
        return { evidenceAdmissionPipeline: new UnavailableReaderAdmission() };
      endpoint = resolved;
      boundary =
        modelRoleResidency(choice) === "LOCAL_ONLY"
          ? { residency: "LOCAL_ONLY", paid: false }
          : { residency: "EXTERNAL_ALLOWED", paid: true };
    } else {
      endpoint = options.config;
      boundary = deploymentReaderBoundary(options.config);
      if (
        boundary.residency === "LOCAL_ONLY" &&
        readPassages === options.config.shortlistSize
      )
        return {};
    }
    const pipeline =
      !choice && readPassages === options.config.shortlistSize
        ? options.deploymentPipeline
        : // A model under test is not kept: it may never be saved.
          pipelineFor(endpoint, readPassages, !readerRole);
    if (boundary.residency === "LOCAL_ONLY" && !boundary.paid)
      return { evidenceAdmissionPipeline: pipeline };
    return {
      evidenceAdmissionPipeline: new ResidencyBoundedAdmission(
        pipeline,
        boundary,
        await options.spaceResidency(spaceId),
        options.documentBoundaries,
      ),
    };
  };
}
