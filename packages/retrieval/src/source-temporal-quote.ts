import { uniqueSourceAnswerValueSpan } from "./answer-value-evidence.js";
import { explicitFullCalendarDateKeys } from "./explicit-calendar-date.js";
import {
  explicitSourceEntityIdentifiers,
  explicitSourceEntityIdentifiersMatch,
  markdownVisibleSource,
} from "./markdown-visible-source.js";
import { sourceSpanUsesCodePointBoundaries } from "./source-verification.js";

// Restrict the exceptional span extension to a source-located numeric value
// next to a requested lexical predicate. This is necessary but NOT sufficient
// to prove an arbitrary subject/metric/value relation. Ambiguous claims stay
// withheld by the independent structural and proposition guards.
const GRAMMAR = new Set([
  "what",
  "which",
  "when",
  "where",
  "who",
  "how",
  "the",
  "was",
  "were",
  "is",
  "are",
  "did",
  "does",
  "do",
  "on",
  "in",
  "of",
  "at",
  "as",
  "to",
  "for",
  "a",
  "an",
  "and",
  "or",
  "with",
  "from",
  "during",
  "que",
  "cual",
  "cuanto",
  "cuantos",
  "el",
  "la",
  "los",
  "las",
  "de",
  "del",
  "en",
  "por",
  "fue",
  "es",
  "son",
  "al",
  "con",
  "una",
  "uno",
  "y",
  "o",
  "se",
  "su",
]);
const normalizedWord = (value: string): string =>
  value.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase("en-US");
const nonSemanticTokens = (value: string) =>
  [...value.matchAll(/[\p{L}\p{M}]{3,}/gu)]
    .map((match) => ({
      word: normalizedWord(match[0]),
      from: match.index!,
      to: match.index! + match[0].length,
    }))
    .filter((token) => token.word.length >= 3 && !GRAMMAR.has(token.word));

function numericAnswerAttributedToQuestionWords(
  question: string,
  sourceQuote: string,
  numberStart: number,
  numberEnd: number,
): boolean {
  // Names/codes in questions are not metric predicates. A code like H-8
  // cannot be mistaken for an attribute merely by sharing a source word.
  const withoutEntityIds = question.replace(
    /(?<![\p{L}\p{N}])[\p{L}][\p{L}\p{N}]*-\d[\p{L}\p{N}-]*/gu,
    " ",
  );
  const requested = new Set(
    nonSemanticTokens(withoutEntityIds).map((x) => x.word),
  );
  if (!requested.size) return false;
  const terms = nonSemanticTokens(sourceQuote);
  if (!terms.length) return false;
  const byDistance = terms
    .map((term) => ({
      word: term.word,
      separation:
        term.to <= numberStart
          ? numberStart - term.to
          : term.from >= numberEnd
            ? term.from - numberEnd
            : 0,
    }))
    .sort((a, b) => a.separation - b.separation);
  const nearest = byDistance[0]!.separation;
  // Do not borrow a battery term from a far-away assertion when the value is
  // immediately beside a different measured attribute. A short function-word
  // gap and two adjacent text tokens are tolerated, never cross-sentence.
  return byDistance.some(
    (term) =>
      requested.has(term.word) &&
      term.separation <= nearest + 3 &&
      term.separation <= 12,
  );
}

/**
 * A narrowly bounded SOURCE-only quotation repair: the model sometimes
 * quotes the measurement but omits an immediately leading date preamble.
 *
 * Never append generated words or borrow dates from unrelated sentences,
 * metadata or another asset's assertion. Only an exact date, directly before
 * a single source-located numeric answer and its literal entity, may extend
 * the actual citation offsets back to original SOURCE.
 *
 * NOT a substitute for relation/polarity/conditional entailment, current
 * SOURCE authorization, or structural revalidation by the final guard.
 * Returning null means retain the original model quote (and its safeguards).
 */
export function boundedTemporalPreambleSourceSpan(input: {
  readonly passage: string;
  readonly query: string;
  readonly span: { readonly startOffset: number; readonly endOffset: number };
  readonly extractedAnswer: string;
}): { startOffset: number; endOffset: number } | null {
  const { passage, query, span, extractedAnswer } = input;
  const requestedDays = explicitFullCalendarDateKeys(query);
  if (
    requestedDays.length !== 1 ||
    !Number.isSafeInteger(span.startOffset) ||
    !Number.isSafeInteger(span.endOffset) ||
    span.startOffset <= 0 ||
    span.endOffset <= span.startOffset ||
    span.endOffset > passage.length ||
    !sourceSpanUsesCodePointBoundaries(
      passage,
      span.startOffset,
      span.endOffset,
    )
  ) {
    return null;
  }

  const visible = markdownVisibleSource(passage).text;
  const selected = visible.slice(span.startOffset, span.endOffset);
  if (
    selected !== passage.slice(span.startOffset, span.endOffset) ||
    explicitFullCalendarDateKeys(selected).length > 0 ||
    /(?<![\p{L}\p{N}])(?:19|20)\d{2}(?![\p{L}\p{N}])/u.test(selected) ||
    /[;:?!\n\r]/u.test(selected) ||
    !explicitSourceEntityIdentifiersMatch(query, selected) ||
    explicitSourceEntityIdentifiers(selected).length > 1 ||
    /(?<![\p{L}\p{N}])(?:not|never|no|cannot|without|if|unless|until|but|except|conditional|si|sin|nunca|salvo|cuando|aunque|pero)(?![\p{L}\p{N}])/iu.test(
      selected,
    )
  ) {
    return null;
  }

  // This repair applies only to one source-bound NUMERIC slot. If the quoted
  // text contains multiple measures, the model's selected number cannot
  // establish which metric or asset each measure belongs to.
  const value = uniqueSourceAnswerValueSpan(selected, extractedAnswer, 0);
  if (!value) return null;
  const numerals = [
    ...selected.matchAll(
      /(?<![\p{L}\p{N}_-])\d+(?:[.,]\d+)?(?![\p{L}\p{N}_-])/gu,
    ),
  ];
  if (numerals.length !== 1) return null;
  const number = numerals[0]!;
  const at = number.index ?? -1;
  if (
    at < value.startOffset ||
    at + number[0].length > value.endOffset ||
    !numericAnswerAttributedToQuestionWords(
      query,
      selected,
      at,
      at + number[0].length,
    )
  ) {
    return null;
  }

  // The model may quote the beginning of a conditional/retracted
  // assertion and omit its later qualifier. Only a quote ending at the
  // original clause boundary may be safely extended with a leading date.
  const after = visible.slice(span.endOffset);
  if (
    /^\s*[;.!]\s*(?:however|but|although|except|nevertheless|nonetheless|yet|instead|contrary|pero|aunque|salvo|sin\s+embargo|no\s+obstante)(?![\p{L}\p{N}])/iu.test(
      after,
    )
  ) {
    return null;
  }
  const nextBoundary = after.search(/[;.!?\n\r]/u);
  const unquotedRemainder =
    nextBoundary < 0 ? after : after.slice(0, nextBoundary);
  if (unquotedRemainder.trim()) return null;

  // A semicolon, sentence or line break ends temporal preamble scope.
  const before = visible.slice(0, span.startOffset);
  const lastBreak = Math.max(
    before.lastIndexOf(";"),
    before.lastIndexOf("."),
    before.lastIndexOf("?"),
    before.lastIndexOf("!"),
    before.lastIndexOf("\n"),
    before.lastIndexOf("\r"),
  );
  const start = lastBreak + 1;
  const prefix = visible.slice(start, span.startOffset);
  if (!prefix || prefix.length > 96) return null;

  // Only a standard fronted calendar phrase plus punctuation can precede
  // the measurement. Even one other SOURCE word (actor, condition, other
  // measurement) makes the span unsafe to enlarge.
  const outer = prefix.trim().replace(/,\s*$/u, "").trim();
  const dateText = outer.replace(
    /^(?:(?:on|as\s+of|during|el|en|al|durante)\s+)/iu,
    "",
  );
  const numericISO =
    /^(?:19|20)\d{2}-(?:0?[1-9]|1[0-2])-(?:0?[1-9]|[12]\d|3[01])$/u;
  const numericDMY =
    /^(?:0?[1-9]|[12]\d|3[01])\/(?:0?[1-9]|1[0-2])\/(?:19|20)\d{2}$/u;
  const spelledEnglish = /^[\p{L}\p{M}]+\s+\d{1,2},?\s+(?:19|20)\d{2}$/u;
  const spelledDayFirst =
    /^\d{1,2}\s+(?:de\s+)?[\p{L}\p{M}]+\s+(?:de\s+)?(?:19|20)\d{2}$/u;
  if (
    ![numericISO, numericDMY, spelledEnglish, spelledDayFirst].some((pattern) =>
      pattern.test(dateText),
    )
  ) {
    return null;
  }
  const seenDays = explicitFullCalendarDateKeys(dateText);
  if (seenDays.length !== 1 || seenDays[0] !== requestedDays[0]) {
    return null;
  }
  if (!sourceSpanUsesCodePointBoundaries(passage, start, span.endOffset)) {
    return null;
  }
  return { startOffset: start, endOffset: span.endOffset };
}
