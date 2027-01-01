import {
  RERANK_SERVICES,
  withoutTrailingSlash,
  type VaultRerankService,
} from "@akp/contracts";
import type { BoundedCrossEncoderPort } from "./bounded-cross-encoder-rerank.js";
import {
  ServiceCallError,
  withoutHalfLetter,
  withoutRedirects,
  type ServiceCall,
} from "./service-call.js";

export interface ServiceRerankerOptions {
  timeoutMs?: number;
  fetch?: typeof fetch;
  mayRead?: BoundedCrossEncoderPort["mayRead"];
}

type Row = { index?: unknown; relevance_score?: unknown; score?: unknown };

/** The score of each passage, in the order they were sent. */
function scoresOf(body: unknown, sent: number): number[] {
  const said = (body ?? {}) as { results?: unknown; data?: unknown };
  const rows = Array.isArray(body) ? body : (said.results ?? said.data);
  const scores = new Map<number, number>();
  for (const row of Array.isArray(rows) ? (rows as Row[]) : []) {
    const { index } = row ?? {};
    const score = row?.relevance_score ?? row?.score;
    if (
      typeof index !== "number" ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= sent ||
      scores.has(index) ||
      typeof score !== "number" ||
      !Number.isFinite(score)
    )
      throw new ServiceCallError("MODEL_ANSWER_NOT_VALID");
    scores.set(index, score);
  }
  if (scores.size !== sent)
    throw new ServiceCallError("MODEL_ANSWER_NOT_VALID");
  return Array.from({ length: sent }, (_, index) => scores.get(index)!);
}

/** A hosted model that says how well each passage answers a question. */
export function serviceReranker(
  choice: VaultRerankService,
  call: ServiceCall,
  options: ServiceRerankerOptions = {},
): BoundedCrossEncoderPort {
  const baseUrl = withoutTrailingSlash(choice.baseUrl);
  const format =
    RERANK_SERVICES.find((each) => each.baseUrl === baseUrl)?.format ??
    choice.format ??
    "COMMON";
  const { model } = choice;
  const ask = async (
    apiKey: string,
    query: string,
    passages: readonly string[],
  ): Promise<number[]> => {
    const count = passages.length;
    let response: Response;
    try {
      response = await withoutRedirects(options.fetch ?? globalThis.fetch)(
        `${baseUrl}/rerank`,
        {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
            authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(
            format === "TEI"
              ? { query, texts: passages, truncate: true }
              : {
                  model,
                  query,
                  documents: passages,
                  [format === "VOYAGE" ? "top_k" : "top_n"]: count,
                },
          ),
          signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
        },
      );
    } catch (error) {
      throw new ServiceCallError(
        (error as Error)?.name === "TimeoutError"
          ? "MODEL_TIMEOUT"
          : "MODEL_UNREACHABLE",
      );
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new ServiceCallError(`MODEL_PROVIDER_${response.status}`);
    }
    return scoresOf(await response.json().catch(() => null), count);
  };
  return {
    id: `service:${model}`,
    onlyOrders: true,
    ...(options.mayRead ? { mayRead: options.mayRead } : {}),
    scoreMany: (query, passages) =>
      passages.length
        ? call((apiKey) =>
            ask(
              apiKey,
              withoutHalfLetter(query),
              passages.map(withoutHalfLetter),
            ),
          )
        : Promise.resolve([]),
  };
}
