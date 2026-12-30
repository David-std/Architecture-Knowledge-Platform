import { createHash } from "crypto";
import {
  recordProviderActivation,
  type ProviderCapability,
} from "@akp/observability";
import {
  type QueryTransformationKind,
  type QueryTransformationVariant,
  validateQueryTransformationResult,
} from "@akp/retrieval";
import {
  recordRetrievalQueryTrace,
  type Postgres,
  type TruthSnapshot,
} from "@akp/postgres";
import type { RetrievalExecutionOptions } from "./retrieval-options.js";
import type { GraphScope } from "./scope-policy.js";

export interface QueryTransformContributionTrace {
  transformerId: string;
  traceId: string;
  kind: QueryTransformationKind;
  ordinal: number;
  reason: string;
}
export interface AssistedRetrievalQuery {
  query: string;
  variant?: QueryTransformationVariant;
  trace?: QueryTransformContributionTrace;
  /**
   * How much of it is in the languages of the documents, from 0 to 1: one in
   * a language they are not in has little to say.
   */
  voice?: number;
}

/** The voice of each way of asking, by its ordinal; the question itself is -1. */
export const voicesOf = (
  queries: readonly AssistedRetrievalQuery[],
): ReadonlyMap<number, number> =>
  new Map(
    queries.flatMap(({ variant, voice }) =>
      voice === undefined ? [] : [[variant?.ordinal ?? -1, voice] as const],
    ),
  );
/**
 * Counter labels for a query transformer: translation is its own provider
 * class; the label drops the model and prompt version carried by the id.
 */
export function queryTransformActivation(transformerId: string): {
  capability: ProviderCapability;
  provider: string;
} {
  const provider = transformerId.split(/[:@]/u, 1)[0] ?? transformerId;
  return {
    capability:
      provider === "openai-compatible-translation" ||
      provider === "local-translation"
        ? "translation"
        : "query-transform",
    provider,
  };
}
export async function transformedRetrievalQueries(input: {
  db: Postgres;
  originalQuery: string;
  intent: string;
  spaceId: string;
  vaultIds: string[];
  graphScopes: GraphScope[];
  truthSnapshot: TruthSnapshot;
  assistedChannels: string[];
  /** The languages of the documents, when they are known. */
  languages?: readonly string[];
  options: RetrievalExecutionOptions;
}): Promise<AssistedRetrievalQuery[]> {
  const transformer = input.options.queryTransformer;
  if (!transformer || input.assistedChannels.length === 0) {
    return [{ query: input.originalQuery }];
  }

  const activation = queryTransformActivation(transformer.id);
  recordProviderActivation(
    activation.capability,
    activation.provider,
    "SELECTED",
  );
  try {
    const transformed = validateQueryTransformationResult(
      await transformer.transform({
        originalQuery: input.originalQuery,
        intent: input.intent,
        ...(input.languages ? { languages: input.languages } : {}),
        ...(input.options.queryTransformMaxVariants === undefined
          ? {}
          : { maxVariants: input.options.queryTransformMaxVariants }),
      }),
      input.originalQuery,
      input.options.queryTransformMaxVariants,
    );

    // It had nothing to add: the documents are in the language of the question.
    if (!transformed.variants.length) return [{ query: input.originalQuery }];

    const traceId = await recordRetrievalQueryTrace(input.db, {
      spaceId: input.spaceId,
      actorId: input.options.queryTransformActorId ?? null,
      traceId: input.options.queryTransformTraceId ?? null,
      originalQuery: transformed.originalQuery,
      originalQueryHash: createHash("sha256")
        .update(transformed.originalQuery)
        .digest("hex"),
      intent: input.intent,
      transformerId: transformed.transformerId,
      transformKind: transformed.kind,
      variantsJson: JSON.stringify(transformed.variants),
      variantCount: transformed.variants.length,
      assistedChannels: input.assistedChannels,
      vaultIds: input.vaultIds,
      scopeJson: JSON.stringify({
        vaultIds: input.vaultIds,
        graphScopes: input.graphScopes,
      }),
      truthSnapshotJson: JSON.stringify(input.truthSnapshot),
    });
    if (!traceId) {
      input.options.warningSink?.push("QUERY_TRANSFORM_TRACE_NOT_PERSISTED");
      recordProviderActivation(
        activation.capability,
        activation.provider,
        "FALLBACK",
      );
      return [{ query: input.originalQuery }];
    }

    return [
      { query: input.originalQuery },
      ...transformed.variants.map((variant) => ({
        query: variant.query,
        variant,
        trace: {
          transformerId: transformed.transformerId,
          traceId,
          kind: variant.kind,
          ordinal: variant.ordinal,
          reason: variant.reason,
        },
      })),
    ];
  } catch (error) {
    const code =
      error instanceof Error ? error.message : "QUERY_TRANSFORM_FAILED";
    input.options.warningSink?.push(`QUERY_TRANSFORM_SKIPPED:${code}`);
    recordProviderActivation(
      activation.capability,
      activation.provider,
      "FAILED",
    );
    recordProviderActivation(
      activation.capability,
      activation.provider,
      "FALLBACK",
    );
    return [{ query: input.originalQuery }];
  }
}
