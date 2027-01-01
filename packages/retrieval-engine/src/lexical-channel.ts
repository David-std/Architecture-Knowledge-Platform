import {
  BOUNDED_UNIT_RECALL_SELECTION_MARKER,
  assertionRecallSelectionReason,
  boundedAssertionRecallQuery,
  boundedUnitLexicalRecallQuery,
  loadLexicon,
  queryTerms,
  termsAsMeant,
} from "@akp/retrieval";
import {
  readEmptyWords,
  searchBm25KnowledgeUnits,
  searchExactKnowledgeDocuments,
  searchLexicalKnowledgeDocuments,
} from "@akp/postgres";
import {
  capUnitsPerDocument,
  lexicalRowKey,
  mergeLexicalRows,
  type LexicalSearchRow,
} from "./channel-rows.js";
import type { ChannelContext, UnitChannelBounds } from "./channel-context.js";
import { voicesOf, type AssistedRetrievalQuery } from "./query-variants.js";
import { vocabularyOf } from "./search-words.js";
import { observedRetrieval, recordRetrievalCandidates } from "./telemetry.js";

/** Exact identifier and title matches, including a query acronym locator. */
export async function collectExactRows(context: ChannelContext) {
  const { db, input, channels, retrievalScope, internalCandidateLimit } =
    context;
  const options = context.options;
  // A natural-language question may carry a precise document suffix (for
  // example "principio de responsabilidad única SRP" -> CON-SRP). Keep this
  // bounded and scoped by the same SQL predicates as full-ID lookups.
  const queryAcronyms =
    input.query.trim().split(/\s+/u).length > 1
      ? [...new Set(input.query.match(/\b[A-Z][A-Z0-9]{2,7}\b/gu) ?? [])].slice(
          0,
          3,
        )
      : [];
  const exactRows = channels.has("exact")
    ? await observedRetrieval("exact", () =>
        searchExactKnowledgeDocuments(db, retrievalScope, {
          query: input.query,
          acronyms: queryAcronyms,
          limit: internalCandidateLimit,
        }),
      )
    : [];
  // An acronym embedded in a question is only an exact locator when it
  // identifies one scoped document. A broad acronym such as CQRS otherwise
  // gives arbitrary matching IDs exact-channel rank ahead of question terms.
  const acronymMatches = exactRows.filter(
    (row) => row.match_reason === "exact:query-acronym",
  );
  const exact = {
    rows:
      acronymMatches.length > 1
        ? exactRows.filter((row) => row.match_reason !== "exact:query-acronym")
        : exactRows,
  };
  recordRetrievalCandidates("exact", exact.rows.length);
  if (channels.has("exact")) options.availableChannelSink?.add("exact");
  return exact;
}

/** Every word is somewhere in the document, and not in one place of it. */
const isSpreadOverTheDocument = (row: LexicalSearchRow): boolean =>
  row.match_reason?.endsWith("lexical:body-terms") === true;

/**
 * The lexical channel: every-term matches, assertion recall, BM25 units and
 * the opt-in bounded unit recall, for the original query and its variants.
 */
export async function collectLexicalRows(
  context: ChannelContext,
  assistedQueries: readonly AssistedRetrievalQuery[],
  bounds: UnitChannelBounds & {
    boundedUnitDepth: number;
    structuredRowLexicalContext: boolean;
  },
) {
  const { db, input, channels, retrievalScope, internalCandidateLimit } =
    context;
  const options = context.options;
  const {
    unitChannelFetchLimit,
    maxUnitsPerDocument,
    boundedUnitDepth,
    structuredRowLexicalContext,
  } = bounds;
  const voices = voicesOf(assistedQueries);
  const lexicalRows: LexicalSearchRow[] = [];
  const bm25Rows: LexicalSearchRow[] = [];
  const lexicalBm25 =
    options.lexicalBm25 ??
    (input.lexicalRanking
      ? input.lexicalRanking === "BM25"
      : process.env.AKP_LEXICAL_BM25_ENABLED !== "false");
  const assertionRecallRows: LexicalSearchRow[] = [];
  const boundedUnitRecallRows: LexicalSearchRow[] = [];
  if (channels.has("lexical") || channels.has("graph")) {
    const vocabulary = await vocabularyOf(db, context.vaultIds);
    const lexicon = () => loadLexicon().catch(() => () => true);
    for (const assisted of assistedQueries) {
      const terms = queryTerms(assisted.query, vocabulary);
      // "por", "que" or "the" say nothing of the subject. Where the documents
      // are in another language they are rare, and passed for its best clue.
      const empty = await readEmptyWords(
        db,
        terms.map(({ term }) => term),
      );
      const telling = terms.filter(({ term }) => !empty.has(term));
      const queryLexical = (orTerms: string | null, unitOnly = false) =>
        observedRetrieval("lexical", () =>
          searchLexicalKnowledgeDocuments(db, retrievalScope, {
            query: assisted.query,
            terms,
            limit: internalCandidateLimit,
            orTerms,
            unitOnly,
            unitsPerDocument: boundedUnitDepth,
            structuredRowContext: structuredRowLexicalContext,
          }),
        );
      const strict = await queryLexical(null);
      if (lexicalBm25) {
        const asked = telling.length ? telling : terms;
        const asMeant = input.exactWords
          ? asked
          : await termsAsMeant(asked, vocabulary, lexicon);
        const ranked = await observedRetrieval("lexical", () =>
          searchBm25KnowledgeUnits(db, retrievalScope, {
            terms: asMeant,
            limit: unitChannelFetchLimit,
          }),
        );
        bm25Rows.push(
          ...capUnitsPerDocument(
            ranked,
            maxUnitsPerDocument,
            internalCandidateLimit,
          ).map((row) =>
            assisted.variant
              ? {
                  ...row,
                  match_reason: `lexical:transformed:${assisted.variant.kind}:${row.match_reason}`,
                  query_variant_kind: assisted.variant.kind,
                  query_variant_ordinal: assisted.variant.ordinal,
                  ...(assisted.trace
                    ? { query_transform_trace: assisted.trace }
                    : {}),
                }
              : row,
          ),
        );
      }
      lexicalRows.push(
        ...strict.map((row) =>
          assisted.variant
            ? {
                ...row,
                match_reason: `lexical:transformed:${assisted.variant.kind}:${row.match_reason}`,
                query_variant_kind: assisted.variant.kind,
                query_variant_ordinal: assisted.variant.ordinal,
                ...(assisted.trace
                  ? { query_transform_trace: assisted.trace }
                  : {}),
              }
            : row,
        ),
      );

      const assertionTerms = options.benchmarkDisableAssertionRecall
        ? null
        : boundedAssertionRecallQuery(assisted.query);
      if (assertionTerms) {
        const assertionRecall = await queryLexical(assertionTerms);
        assertionRecallRows.push(
          ...assertionRecall.map((row) => {
            const tagged = {
              ...row,
              match_reason: assertionRecallSelectionReason(row.match_reason),
            };
            return assisted.variant
              ? {
                  ...tagged,
                  match_reason: `lexical:transformed:${assisted.variant.kind}:${tagged.match_reason}`,
                  query_variant_kind: assisted.variant.kind,
                  query_variant_ordinal: assisted.variant.ordinal,
                  ...(assisted.trace
                    ? { query_transform_trace: assisted.trace }
                    : {}),
                }
              : tagged;
          }),
        );
      }
      // Query-only, opt-in recovery of non-claim Markdown indexed units.
      // Two distinct original query lexemes must match within one unit's
      // searchable fields; SOURCE correspondence remains a later check.
      // Preserve the original question for all downstream Reader/Writer checks.
      const unitTerms = options.experimentalBoundedUnitLexicalRecall
        ? boundedUnitLexicalRecallQuery(assisted.query)
        : null;
      if (unitTerms) {
        const supplemental = await queryLexical(unitTerms, true);
        boundedUnitRecallRows.push(
          ...supplemental.map((row) => ({
            ...row,
            match_reason: assisted.variant
              ? `lexical:transformed:${assisted.variant.kind}:${BOUNDED_UNIT_RECALL_SELECTION_MARKER}${row.match_reason}`
              : `${BOUNDED_UNIT_RECALL_SELECTION_MARKER}${row.match_reason}`,
            ...(assisted.variant
              ? {
                  query_variant_kind: assisted.variant.kind,
                  query_variant_ordinal: assisted.variant.ordinal,
                  ...(assisted.trace
                    ? { query_transform_trace: assisted.trace }
                    : {}),
                }
              : {}),
          })),
        );
      }
    }
  }
  const wholeQuestionRows = mergeLexicalRows(lexicalRows, voices).slice(
    0,
    internalCandidateLimit,
  );
  // A document can have every word of the question spread over sections that
  // have nothing to do with it: it follows the passages that speak of it.
  const spreadRows = wholeQuestionRows.filter(isSpreadOverTheDocument);
  const strictLexicalRows = wholeQuestionRows
    .filter((row) => !isSpreadOverTheDocument(row))
    .map((row) => ({ ...row, has_every_word: true }));
  const strictLexicalKeys = new Set(strictLexicalRows.map(lexicalRowKey));
  const directAssertionRecallRows = mergeLexicalRows(
    assertionRecallRows,
    voices,
  )
    .filter((row) => !strictLexicalKeys.has(lexicalRowKey(row)))
    .slice(0, internalCandidateLimit);
  // Every-term and assertion matches keep their place; BM25 then ranks the
  // units that share only some of the question's terms, which is the usual
  // case for natural-language questions.
  const assertionKeys = new Set(
    [...strictLexicalRows, ...directAssertionRecallRows].map(lexicalRowKey),
  );
  const bm25LexicalRows = mergeLexicalRows(bm25Rows, voices)
    .filter((row) => !assertionKeys.has(lexicalRowKey(row)))
    .slice(0, internalCandidateLimit);
  const precedingKeys = new Set(
    [
      ...strictLexicalRows,
      ...bm25LexicalRows,
      ...directAssertionRecallRows,
    ].map(lexicalRowKey),
  );
  const additionalUnitRows = mergeLexicalRows(boundedUnitRecallRows, voices)
    .filter((row) => !precedingKeys.has(lexicalRowKey(row)))
    .slice(0, Math.min(32, internalCandidateLimit));
  const lexical = {
    rows: [
      ...strictLexicalRows,
      ...directAssertionRecallRows,
      ...bm25LexicalRows,
      ...additionalUnitRows,
      ...spreadRows.filter((row) => !precedingKeys.has(lexicalRowKey(row))),
    ],
  };
  recordRetrievalCandidates("lexical", lexical.rows.length);
  if (channels.has("lexical")) {
    options.availableChannelSink?.add("lexical");
  }
  return lexical;
}
