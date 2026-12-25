import {
  searchContextPackDocuments,
  searchProjectCodeDocuments,
  searchRawSourceDocuments,
} from "@akp/postgres";
import type { CodeChannelRow } from "./channel-rows.js";
import type { ChannelContext } from "./channel-context.js";
import type { CodeChannelCandidate } from "./retrieval-options.js";
import type { GraphScope } from "./scope-policy.js";
import {
  contextFragmentTruthRef,
  type RetrievalTruthGuard,
} from "./truth-guard.js";

/** Context-pack fragments matching the query, truth-filtered. */
export async function collectContextPackRows(
  context: ChannelContext,
  truth: RetrievalTruthGuard,
) {
  const { db, input, channels, retrievalScope } = context;
  const options = context.options;
  const contextPack = {
    rows: channels.has("context-pack")
      ? await searchContextPackDocuments(db, retrievalScope, {
          query: input.query,
          limit: Math.max(input.limit, 10),
        })
      : [],
  };
  if (contextPack.rows.length > 0) {
    contextPack.rows.splice(
      0,
      contextPack.rows.length,
      ...(await truth.filterDerived(contextPack.rows, {
        derivedStoreKind: "CONTEXT_FRAGMENT",
        ref: contextFragmentTruthRef,
        warningKind: "CONTEXT_FRAGMENT",
        warningId: (row) => row.id,
        telemetryChannel: "context-pack",
      })),
    );
  }
  if (channels.has("context-pack")) {
    options.availableChannelSink?.add("context-pack");
  }
  return contextPack;
}

/** Raw source documents, only inside the authorized source-read scopes. */
export async function collectRawRows(
  context: ChannelContext,
  rawScopes: readonly GraphScope[],
) {
  const { db, input, channels, retrievalScope } = context;
  const options = context.options;
  const rawFallback = {
    rows:
      channels.has("raw") && rawScopes.length > 0
        ? await searchRawSourceDocuments(db, retrievalScope, {
            query: input.query,
            limit: Math.max(input.limit, 10),
            rawScopesJson: JSON.stringify(
              rawScopes.map((scope) => ({
                vault_id: scope.vaultId,
                path_prefix: scope.pathPrefix,
              })),
            ),
          })
        : [],
  };
  if (channels.has("raw")) options.availableChannelSink?.add("raw");
  return rawFallback;
}

/**
 * Rows of the `code` channel. The project's code (or, without a project, the
 * documents of the project layer) is read only when the plan selected `code`;
 * every other plan, including every ordinary document question, never reaches
 * a code graph.
 */
export async function readCodeChannelRows(
  channels: ReadonlySet<string>,
  loadCodeCandidates: (() => Promise<CodeChannelCandidate[]>) | undefined,
  searchSnapshotDocuments: () => Promise<CodeChannelRow[]>,
): Promise<CodeChannelRow[]> {
  if (!channels.has("code")) return [];
  if (!loadCodeCandidates) return searchSnapshotDocuments();
  return (await loadCodeCandidates()).map((candidate) => ({
    id: candidate.id,
    document_revision: candidate.documentRevision,
    match_reason: candidate.reason,
    ...(candidate.supportText
      ? { code_support_text: candidate.supportText }
      : {}),
    code_citations: candidate.citations,
  }));
}

/** The code channel rows with their citations and support text by document. */
export async function collectCodeRows(context: ChannelContext) {
  const { db, input, channels, retrievalScope } = context;
  const options = context.options;
  const codeFallback = {
    rows: await readCodeChannelRows(channels, options.loadCodeCandidates, () =>
      searchProjectCodeDocuments(db, retrievalScope, {
        query: input.query,
        limit: Math.max(input.limit, 10),
      }),
    ),
  };
  if (channels.has("code")) options.availableChannelSink?.add("code");
  const codeCitationsByCandidate = new Map(
    codeFallback.rows.map((row) => [String(row.id), row.code_citations ?? []]),
  );
  const codeSupportByCandidate = new Map(
    codeFallback.rows.flatMap((row) =>
      typeof row.code_support_text === "string" && row.code_support_text.trim()
        ? [[String(row.id), row.code_support_text.trim()] as const]
        : [],
    ),
  );
  return { codeFallback, codeCitationsByCandidate, codeSupportByCandidate };
}
