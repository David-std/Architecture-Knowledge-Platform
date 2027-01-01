/** What the API offers below a search box. */
export interface SearchSuggestions {
  suggestions: Array<
    | { kind: "WORDS"; text: string; corrected: boolean }
    | { kind: "DOCUMENT"; text: string; documentId: string }
  >;
}

interface Corrected {
  query: string;
  corrections: Array<{ from: string; to: string }>;
}

/** What the API searched when it is not letter by letter what was asked. */
export interface UnderstoodQuery extends Corrected {
  asked: string;
  suggestion: (Corrected & { others?: string[] }) | null;
}

/** What may have been meant, the likeliest first. */
export const meantOnes = (understood: UnderstoodQuery | undefined): string[] =>
  understood?.suggestion
    ? [understood.suggestion.query, ...(understood.suggestion.others ?? [])]
    : [];
