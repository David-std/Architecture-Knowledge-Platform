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
import type {
  EvidenceReaderDefaults,
  EvidenceReaderRuntimeConfig,
} from "./runtime-config.js";
import { endpointAllowed } from "./model-roles.js";

/** Model endpoint of one Reader; the rest comes from the deployment config. */
export interface ReaderEndpoint {
  baseUrl: string;
  model: string;
  apiKey: string | null;
  timeoutMs: number;
  /** Told how each call to it went. */
  watched?: <T>(call: () => Promise<T>) => Promise<T>;
}

/** A refused call is one that went wrong, though it was answered. */
const watchedFetch =
  (watched: NonNullable<ReaderEndpoint["watched"]>): typeof fetch =>
  async (input, init) => {
    let refused: Response | undefined;
    try {
      return await watched(async () => {
        const response = await fetch(input, init);
        if (response.ok) return response;
        refused = response;
        throw new Error(`MODEL_PROVIDER_${response.status}`);
      });
    } catch (error) {
      if (refused) return refused;
      throw error;
    }
  };

/** The single construction path of a Reader verifier. */
export function buildReaderVerifier(
  config: EvidenceReaderRuntimeConfig | EvidenceReaderDefaults,
  shortlist: EvidenceShortlistScorer | undefined,
  overrides: { endpoint?: ReaderEndpoint; readPassages?: number } = {},
): ReaderEvidenceVerifier {
  const endpoint =
    overrides.endpoint ?? ("baseUrl" in config ? config : undefined);
  if (!endpoint) throw new Error("EVIDENCE_READER_WITHOUT_MODEL");
  const shortlistSize = overrides.readPassages ?? config.shortlistSize;
  return new ReaderEvidenceVerifier({
    reader: new OpenAICompatibleEvidenceReader({
      baseUrl: endpoint.baseUrl,
      model: endpoint.model,
      timeoutMs: endpoint.timeoutMs,
      // A model that thinks before it answers spends them on that first.
      maxOutputTokens: overrides.endpoint
        ? Math.max(config.maxOutputTokens, 1024)
        : config.maxOutputTokens,
      ...(config.reasoningEffort
        ? { reasoningEffort: config.reasoningEffort }
        : {}),
      jsonResponseFormat: config.jsonResponseFormat,
      structuredResponseSchema: config.structuredResponseSchema,
      ...(endpoint.apiKey ? { apiKey: endpoint.apiKey } : {}),
      ...("watched" in endpoint && endpoint.watched
        ? { fetch: watchedFetch(endpoint.watched) }
        : {}),
    }),
    // Without one the passages are read in the order they were found in.
    ...(shortlist ? { shortlist } : {}),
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
  /** The deployment's Reader, or how one reads where it has none. */
  config: EvidenceReaderRuntimeConfig | EvidenceReaderDefaults;
  shortlist?: EvidenceShortlistScorer | undefined;
  admissionTimeoutMs: number;
  /** The deployment Reader's admission, reused for its default budget. */
  deploymentPipeline?: LayeredEvidenceAdmissionEvaluator | undefined;
  allowedEndpoints: readonly string[];
  /** The variables of the server with the keys pasted in the space opened. */
  credentials?: (
    spaceId: string,
    names: readonly string[],
  ) => Promise<NodeJS.ProcessEnv>;
  /** Keeps how the calls to the Reader a space chose went. */
  watched?: (
    spaceId: string,
    model: string,
  ) => NonNullable<ReaderEndpoint["watched"]>;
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
    spaceId: string,
  ) => {
    const key = JSON.stringify([
      endpoint.baseUrl,
      endpoint.model,
      endpoint.apiKey,
      endpoint.timeoutMs,
      readPassages,
      // Whose calls are being watched.
      endpoint.watched ? spaceId : null,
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
    const runs = (
      evidenceAdmissionPipeline: LayeredEvidenceAdmissionEvaluator,
    ): RequestReaderOverrides => ({
      evidenceAdmissionPipeline,
      evidenceVerifierMode: "LAYERED",
    });
    if (choice) {
      const resolved = spaceReaderEndpoint(
        choice,
        options.config,
        options.allowedEndpoints,
        "credentialEnv" in choice
          ? await options.credentials?.(spaceId, [choice.credentialEnv])
          : undefined,
      );
      if (!resolved) return runs(new UnavailableReaderAdmission());
      endpoint =
        options.watched && !readerRole
          ? { ...resolved, watched: options.watched(spaceId, choice.model) }
          : resolved;
      boundary =
        modelRoleResidency(choice) === "LOCAL_ONLY"
          ? { residency: "LOCAL_ONLY", paid: false }
          : { residency: "EXTERNAL_ALLOWED", paid: true };
    } else {
      // Nobody chose one: the support check decides, as it always did.
      if (!("baseUrl" in options.config)) return {};
      endpoint = options.config;
      boundary = deploymentReaderBoundary(options.config);
      if (
        boundary.residency === "LOCAL_ONLY" &&
        readPassages === options.config.shortlistSize
      )
        return {};
    }
    const pipeline =
      !choice &&
      options.deploymentPipeline &&
      readPassages === options.config.shortlistSize
        ? options.deploymentPipeline
        : // A model under test is not kept: it may never be saved.
          pipelineFor(endpoint, readPassages, !readerRole, spaceId);
    if (boundary.residency === "LOCAL_ONLY" && !boundary.paid)
      return runs(pipeline);
    return runs(
      new ResidencyBoundedAdmission(
        pipeline,
        boundary,
        await options.spaceResidency(spaceId),
        options.documentBoundaries,
      ),
    );
  };
}
