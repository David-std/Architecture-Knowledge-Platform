import { localized, t } from "./i18n";
/**
 * The knowledge base settings form: the text a person edits (`RagDraft`),
 * its conversion from and to the stored settings, and the ready-made
 * profiles. Everything here is pure; the API validates every value again.
 */
import {
  HYBRID_CHANNELS,
  type HybridChannel,
  type RetrievalCapabilities,
  type RetrievalSettings,
} from "./settings";

const DRAFT_FIELDS = [
  "embeddingProvider",
  "embeddingModel",
  "embeddingDigest",
  "embeddingBaseUrl",
  "embeddingDimensions",
  "embeddingService",
  "embeddingServiceModel",
  "lexicalRanking",
  "rerank",
  "rerankCandidates",
  "rerankService",
  "rerankServiceModel",
  "rerankServiceFormat",
  "fusion",
  "adaptiveAlpha",
  "documentLengthPrior",
  "weight_exact",
  "weight_lexical",
  "weight_vector",
  "entityGraph",
  "overview",
  "queryTransform",
  "readerRankingMode",
  "readPassages",
  "contextPassages",
  "expandedDocuments",
  "contextChars",
  "focusedRetry",
  "minimumTrust",
  "flaggedSources",
  "agentMinimumTrust",
  "agentFlaggedSources",
] as const;

/** As many as the server reads when nothing else is said. */
export const RERANK_CANDIDATES = 30;

export type RagField = (typeof DRAFT_FIELDS)[number];
/** Every field as typed; an empty one keeps the deployment's value. */
export type RagDraft = Record<RagField, string>;

/** The choice of a hosted service, in both lists that offer it. */
export const SERVICE = "SERVICE";

const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";

const onOff = (value: boolean | undefined) =>
  value === undefined ? "" : value ? "on" : "off";
const numeric = (value: number | undefined) =>
  value === undefined ? "" : String(value);

/** How many passages the Writer gets unless the base says another number. */
export const CONTEXT_PASSAGES = "6";

/** The models of meaning that run inside AKP, as the form names them. */
const INCLUDED = "INCLUDED:";
export const INCLUDED_MODELS = localized(
  (): Array<[value: string, label: string]> => [
    [`${INCLUDED}multilingual-e5-small`, t("E5 pequeño: ligero y rápido")],
    [
      `${INCLUDED}bge-m3`,
      t("BGE-M3: encuentra más, y tarda mucho más en preparar la base"),
    ],
  ],
);

/** What the server indexes with, by the name the form gives it. */
export const recommendedModel = (model: string | undefined): string => {
  const included = INCLUDED_MODELS.find(
    ([value]) =>
      model?.toLowerCase().endsWith(value.slice(INCLUDED.length)) ?? false,
  );
  return included || model
    ? t`Recomendado: ${included?.[1] ?? model ?? ""}`
    : t("Recomendado");
};

export function draftFromSettings(settings: RetrievalSettings): RagDraft {
  const embedding =
    settings.embedding?.providerKind === "OLLAMA_LOCAL"
      ? settings.embedding
      : undefined;
  const service =
    settings.embedding?.providerKind === "OPENAI_COMPATIBLE"
      ? settings.embedding
      : undefined;
  const reranker = settings.rerank?.service;
  const weights = settings.hybrid?.weights;
  return {
    embeddingProvider: embedding
      ? "OLLAMA_LOCAL"
      : settings.embedding?.providerKind === "INCLUDED"
        ? INCLUDED + settings.embedding.model
        : service
          ? SERVICE
          : "",
    embeddingModel: embedding?.model ?? "",
    embeddingDigest: embedding?.modelDigest ?? "",
    embeddingBaseUrl: embedding?.baseUrl ?? DEFAULT_OLLAMA_URL,
    embeddingDimensions: numeric((embedding ?? service)?.dimensions),
    embeddingService: service?.baseUrl ?? "",
    embeddingServiceModel: service?.model ?? "",
    lexicalRanking: settings.lexicalRanking ?? "",
    rerank:
      reranker && settings.rerank?.enabled
        ? SERVICE
        : onOff(settings.rerank?.enabled),
    rerankService: reranker?.baseUrl ?? "",
    rerankServiceModel: reranker?.model ?? "",
    rerankServiceFormat: reranker?.format ?? "",
    rerankCandidates: numeric(settings.rerank?.candidates),
    fusion: settings.hybrid?.fusion ?? "",
    adaptiveAlpha: onOff(settings.hybrid?.adaptiveAlpha),
    documentLengthPrior: numeric(settings.hybrid?.documentLengthPrior),
    weight_exact: numeric(weights?.exact),
    weight_lexical: numeric(weights?.lexical),
    weight_vector: numeric(weights?.vector),
    entityGraph: onOff(settings.hybrid?.entityGraph),
    overview: onOff(settings.overview?.enabled),
    queryTransform: settings.queryTransform ?? "",
    readerRankingMode: settings.reader?.rankingMode ?? "",
    readPassages: numeric(settings.reader?.readPassages),
    contextPassages: numeric(settings.answer?.contextPassages),
    expandedDocuments: numeric(settings.answer?.expandedDocuments),
    contextChars: numeric(settings.answer?.contextChars),
    focusedRetry: onOff(settings.answer?.focusedRetry),
    minimumTrust: settings.answer?.minimumTrust ?? "",
    flaggedSources: settings.answer?.flaggedSources ?? "",
    agentMinimumTrust: settings.agents?.minimumTrust ?? "",
    agentFlaggedSources: settings.agents?.flaggedSources ?? "",
  };
}

/** Accepted range of each numeric field, as the API contract states it. */
export const NUMBER_RANGES = {
  embeddingDimensions: { min: 1, max: 2000, integer: true },
  rerankCandidates: { min: 1, max: 100, integer: true },
  documentLengthPrior: { min: 0, max: 2, integer: false },
  weight_exact: { min: 0.01, max: 10, integer: false },
  weight_lexical: { min: 0.01, max: 10, integer: false },
  weight_vector: { min: 0.01, max: 10, integer: false },
  readPassages: { min: 1, max: 16, integer: true },
  contextPassages: { min: 1, max: 8, integer: true },
  expandedDocuments: { min: 1, max: 8, integer: true },
  contextChars: { min: 4000, max: 48000, integer: true },
} as const satisfies Partial<
  Record<RagField, { min: number; max: number; integer: boolean }>
>;
export type RagNumberField = keyof typeof NUMBER_RANGES;

export type RagErrors = Partial<Record<RagField, string>>;

/** Drops absent values, and the group itself when nothing is set in it. */
function group<T extends object>(values: T): T | undefined {
  const entries = Object.entries(values).filter(([, v]) => v !== undefined);
  return entries.length ? (Object.fromEntries(entries) as T) : undefined;
}

/**
 * The settings a draft describes. Empty fields are left out, so the base
 * keeps the deployment's value; a value that cannot be read is an error and
 * never silently dropped.
 */
export function settingsFromDraft(
  draft: RagDraft,
  rerankCandidatesDefault = RERANK_CANDIDATES,
): { settings: RetrievalSettings; errors: RagErrors } {
  const errors: RagErrors = {};
  const number = (field: RagNumberField): number | undefined => {
    const raw = draft[field].trim().replace(",", ".");
    if (!raw) return undefined;
    const { min, max, integer } = NUMBER_RANGES[field];
    const value = Number(raw);
    if (
      !Number.isFinite(value) ||
      value < min ||
      value > max ||
      (integer && !Number.isInteger(value))
    ) {
      errors[field] =
        t`Escribe un número ${integer ? t("entero ") : ""}entre ${min} y ${max}.`;
      return undefined;
    }
    return value;
  };
  const choice = <T extends string>(field: RagField) =>
    (draft[field] || undefined) as T | undefined;
  const toggle = (field: RagField) =>
    draft[field] ? draft[field] === "on" : undefined;

  const settings: RetrievalSettings = {};
  const included = draft.embeddingProvider.startsWith(INCLUDED)
    ? draft.embeddingProvider.slice(INCLUDED.length)
    : "";
  if (included === "multilingual-e5-small" || included === "bge-m3")
    settings.embedding = { providerKind: "INCLUDED", model: included };
  if (draft.embeddingProvider === "OLLAMA_LOCAL") {
    const model = draft.embeddingModel.trim();
    const modelDigest = draft.embeddingDigest
      .trim()
      .toLowerCase()
      .replace(/^sha256:/u, "");
    const dimensions = number("embeddingDimensions");
    if (!/^[a-z0-9][a-z0-9._:/-]{0,127}$/u.test(model))
      errors.embeddingModel = t(
        "Escribe el nombre del modelo, como bge-m3:latest.",
      );
    if (!/^[a-f0-9]{64}$/u.test(modelDigest))
      errors.embeddingDigest = t(
        "La huella tiene 64 caracteres: cifras y letras de la a a la f.",
      );
    if (dimensions === undefined && !errors.embeddingDimensions)
      errors.embeddingDimensions = t("Indica el tamaño de los vectores.");
    settings.embedding = {
      providerKind: "OLLAMA_LOCAL",
      model,
      modelDigest,
      baseUrl: draft.embeddingBaseUrl || DEFAULT_OLLAMA_URL,
      dimensions: dimensions ?? 0,
    };
  }
  const hostedModel = (field: RagField) => {
    const model = draft[field].trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/u.test(model))
      errors[field] = t("Escribe el nombre del modelo en ese servicio.");
    return model;
  };
  if (draft.embeddingProvider === SERVICE) {
    const dimensions = number("embeddingDimensions");
    settings.embedding = {
      providerKind: "OPENAI_COMPATIBLE",
      model: hostedModel("embeddingServiceModel"),
      baseUrl: draft.embeddingService,
      ...(dimensions === undefined ? {} : { dimensions }),
    };
  }
  const lexicalRanking = choice<"BM25" | "ALL_TERMS">("lexicalRanking");
  if (lexicalRanking) settings.lexicalRanking = lexicalRanking;
  const candidates = number("rerankCandidates");
  if (draft.rerank)
    settings.rerank = {
      enabled: draft.rerank !== "off",
      candidates: candidates ?? rerankCandidatesDefault,
      ...(draft.rerank === SERVICE
        ? {
            service: {
              baseUrl: draft.rerankService,
              model: hostedModel("rerankServiceModel"),
              ...(draft.rerankServiceFormat
                ? { format: draft.rerankServiceFormat }
                : {}),
            },
          }
        : {}),
    };
  const weights: Partial<Record<HybridChannel, number>> = {};
  for (const channel of HYBRID_CHANNELS) {
    const weight = number(`weight_${channel}`);
    if (weight !== undefined) weights[channel] = weight;
  }
  const hybrid = group({
    fusion: choice<"RRF" | "WEIGHTED_RRF">("fusion"),
    adaptiveAlpha: toggle("adaptiveAlpha"),
    documentLengthPrior: number("documentLengthPrior"),
    entityGraph: toggle("entityGraph"),
    weights: group(weights),
  });
  if (hybrid) settings.hybrid = hybrid as RetrievalSettings["hybrid"] & object;
  const queryTransform =
    choice<NonNullable<RetrievalSettings["queryTransform"]>>("queryTransform");
  if (queryTransform) settings.queryTransform = queryTransform;
  const reader = group({
    rankingMode: choice<"OFF" | "PROMOTE_CONFIRMED" | "PROMOTE_AND_DEMOTE">(
      "readerRankingMode",
    ),
    readPassages: number("readPassages"),
  });
  if (reader) settings.reader = reader as RetrievalSettings["reader"] & object;
  const overview = group({ enabled: toggle("overview") });
  if (overview)
    settings.overview = overview as RetrievalSettings["overview"] & object;
  const answer = group({
    contextPassages: number("contextPassages"),
    expandedDocuments: number("expandedDocuments"),
    contextChars: number("contextChars"),
    focusedRetry: toggle("focusedRetry"),
    minimumTrust: choice<string>("minimumTrust"),
    flaggedSources: choice<"WARN" | "EXCLUDE">("flaggedSources"),
  });
  if (answer) settings.answer = answer as RetrievalSettings["answer"] & object;
  const agents = group({
    minimumTrust: choice<string>("agentMinimumTrust"),
    flaggedSources: choice<"WARN" | "EXCLUDE">("agentFlaggedSources"),
  });
  if (agents) settings.agents = agents as RetrievalSettings["agents"] & object;
  return { settings, errors };
}

/**
 * What a profile sets. The embedding model, the trust and flagged-source
 * policies and the agent floor are the team's decisions, not a speed or
 * precision trade-off, and the entity graph (beta) has a cost per ingested
 * document, so no profile touches them.
 */
export const PROFILE_FIELDS = [
  "lexicalRanking",
  "rerank",
  "rerankCandidates",
  "fusion",
  "adaptiveAlpha",
  "documentLengthPrior",
  "weight_exact",
  "weight_lexical",
  "weight_vector",
  "queryTransform",
  "readerRankingMode",
  "readPassages",
  "contextPassages",
  "expandedDocuments",
  "contextChars",
  "focusedRetry",
] as const satisfies readonly RagField[];
type ProfileField = (typeof PROFILE_FIELDS)[number];

export type ProfileId = "balanced" | "precision" | "fast";

export interface RagProfile {
  label: string;
  summary: string;
  /** What it asks of the server, compared with the other two. */
  cost: string;
  values: Record<ProfileField, string>;
}

const BALANCED: RagProfile["values"] = {
  lexicalRanking: "BM25",
  rerank: "off",
  rerankCandidates: "30",
  fusion: "WEIGHTED_RRF",
  adaptiveAlpha: "off",
  documentLengthPrior: "0.2",
  weight_exact: "3",
  weight_lexical: "1.5",
  weight_vector: "1",
  queryTransform: "ALWAYS",
  readerRankingMode: "OFF",
  readPassages: "4",
  contextPassages: CONTEXT_PASSAGES,
  expandedDocuments: "1",
  contextChars: "16000",
  focusedRetry: "on",
};

/**
 * Starting points, told apart by what they do and what they ask of a server.
 * No times or scores here: ours come from one machine and one set of
 * documents (docs/quality.md) and would mislead
 * anyone else. A team measures its own with "Probar antes de guardar".
 */
export const RAG_PROFILES: Record<ProfileId, RagProfile> = localized(() => ({
  balanced: {
    label: t("Equilibrado"),
    summary: t(
      "Busca por palabras y por significado, y responde sin pasos añadidos. Es un buen comienzo para casi cualquier base.",
    ),
    cost: t("Trabajo normal por pregunta."),
    values: BALANCED,
  },
  precision: {
    label: t("Máxima precisión"),
    summary: t(
      "Relee y ordena los primeros resultados, y entrega al redactor los cuatro primeros documentos por secciones. Conviene cuando la respuesta está repartida entre varios documentos.",
    ),
    cost: t(
      "Tarda más y usa más texto del modelo. Sin tarjeta gráfica, la diferencia se nota mucho.",
    ),
    values: {
      ...BALANCED,
      rerank: "on",
      expandedDocuments: "4",
      contextChars: "48000",
    },
  },
  fast: {
    label: t("Rápido"),
    summary: t(
      "Menos trabajo por pregunta: solo busca en el otro idioma si la original no encuentra nada, y no reintenta la respuesta.",
    ),
    cost: t("El menor."),
    values: {
      ...BALANCED,
      queryTransform: "ON_WEAK_RETRIEVAL",
      readPassages: "2",
      focusedRetry: "off",
    },
  },
}));
export const PROFILE_IDS = Object.keys(RAG_PROFILES) as ProfileId[];

export function applyProfile(draft: RagDraft, id: ProfileId): RagDraft {
  const { values } = RAG_PROFILES[id];
  return {
    ...draft,
    ...values,
    // Who puts the results in order is the team's choice, not the profile's.
    rerank:
      values.rerank === "on" && draft.rerank === SERVICE
        ? SERVICE
        : values.rerank,
  };
}

/**
 * The value each field runs with when left empty, or null when this
 * deployment cannot run that step (so the field changes nothing).
 */
export function deploymentValue(
  field: RagField,
  capabilities: RetrievalCapabilities,
): string | null {
  const { deployment, deploymentHybrid } = capabilities;
  switch (field) {
    case "lexicalRanking":
      return capabilities.deploymentLexicalRanking;
    case "rerank":
      return capabilities.rerankAvailable ? "on" : "off";
    case "rerankCandidates":
      return String(
        capabilities.deploymentRerankCandidates ?? RERANK_CANDIDATES,
      );
    case "fusion":
      return deploymentHybrid.fusion;
    case "adaptiveAlpha":
      return "off";
    case "documentLengthPrior":
      return "0.2";
    case "weight_exact":
    case "weight_lexical":
    case "weight_vector":
      return String(
        deploymentHybrid.weights[
          field.slice("weight_".length) as HybridChannel
        ],
      );
    case "queryTransform":
      return deployment.queryTransform?.mode ?? null;
    case "readerRankingMode":
      return deployment.reader?.rankingMode ?? null;
    case "readPassages":
      return deployment.reader ? String(deployment.reader.readPassages) : null;
    case "contextPassages":
      return CONTEXT_PASSAGES;
    case "expandedDocuments":
      return String(deployment.answer.expandedDocuments);
    case "contextChars":
      return String(deployment.answer.contextChars);
    case "focusedRetry":
      return "on";
    default:
      return null;
  }
}

const canonical = (value: string) => {
  const text = value.trim().replace(",", ".");
  return text !== "" && Number.isFinite(Number(text))
    ? String(Number(text))
    : text;
};

/**
 * The profile whose values the draft runs with, or "custom". Empty fields
 * count as the deployment's value; one this deployment cannot run matches
 * every profile, and the candidate count only matters with reranking on.
 */
export function activeProfile(
  draft: RagDraft,
  capabilities: RetrievalCapabilities,
): ProfileId | "custom" {
  const effective = (field: ProfileField) =>
    field === "rerank" && draft.rerank === SERVICE
      ? "on"
      : draft[field].trim()
        ? canonical(draft[field])
        : deploymentValue(field, capabilities);
  const matches = (id: ProfileId) =>
    PROFILE_FIELDS.every((field) => {
      if (field === "rerankCandidates" && effective("rerank") === "off")
        return true;
      const value = effective(field);
      return value === null || value === RAG_PROFILES[id].values[field];
    });
  return PROFILE_IDS.find(matches) ?? "custom";
}

/** One passage of a settings test, in the order Search returned it. */
export interface TestHit {
  documentId: string;
  unitId?: string;
  title: string;
  path?: string;
  excerpt: string;
  trust: string;
  reasons: string[];
  admitted: boolean;
}

export interface TestRun {
  hits: TestHit[];
  warnings: string[];
  report: {
    source: "SAVED" | "EDITED";
    latencyMs: { total: number; admission: number };
    models: {
      embedding: { provider: string; model: string } | null;
      reranker: { model: string; candidates: number } | null;
      evidenceReader: {
        model: string;
        source: "TEST" | "SPACE" | "DEPLOYMENT";
        available: boolean;
        rankingMode: string;
        readPassages: number;
      } | null;
      queryTransformer: { id: string } | null;
    };
    answer: {
      contextPassages: number;
      expandedDocuments: number;
      contextChars: number;
      focusedRetry: boolean;
    };
  };
}

const hitKey = (hit: TestHit) => hit.unitId ?? hit.documentId;

export type Movement =
  { kind: "same" | "new" } | { kind: "up" | "down"; places: number };

/** Where each passage of `run` was in `previous`, by position. */
export function movements(
  run: readonly TestHit[],
  previous: readonly TestHit[],
): Movement[] {
  const ranks = new Map(previous.map((hit, index) => [hitKey(hit), index]));
  return run.map((hit, index) => {
    const before = ranks.get(hitKey(hit));
    if (before === undefined) return { kind: "new" };
    if (before === index) return { kind: "same" };
    return {
      kind: before > index ? "up" : "down",
      places: Math.abs(before - index),
    };
  });
}

/** Passages of `previous` that `run` no longer returns. */
export function dropped(
  run: readonly TestHit[],
  previous: readonly TestHit[],
): TestHit[] {
  const kept = new Set(run.map(hitKey));
  return previous.filter((hit) => !kept.has(hitKey(hit)));
}

export function movementLabel(movement: Movement): string {
  switch (movement.kind) {
    case "new":
      return t("Nuevo");
    case "same":
      return t("Igual");
    default:
      return `${movement.kind === "up" ? t("Sube") : t("Baja")} ${movement.places} ${movement.places === 1 ? t("puesto") : t("puestos")}`;
  }
}
