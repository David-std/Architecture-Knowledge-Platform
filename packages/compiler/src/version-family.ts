/**
 * Version families: documents that are editions of the same document, such
 * as "Travel policy (version 1)" and "travel-policy-v2.docx". A family is
 * identified by the title with its edition markers removed; an edition is
 * ordered by an explicit version number, else by a date or year.
 *
 * This only proposes supersession for review. It never changes lifecycle by
 * itself: the reviewer accepts or removes the proposed relation.
 */

export interface DocumentEdition {
  /** Title without edition markers, case and accents folded. */
  family: string;
  /** Explicit version number, e.g. [2, 1] for "v2.1". */
  version: number[] | null;
  /** Date or year as YYYY[-MM[-DD]], for ordering when no version exists. */
  date: string | null;
}

const FILE_EXTENSION = /\.[a-z0-9]{2,5}$/iu;
// "v2", "v 2.1", "version 3", "versión 2", "versão 2", "rev. 4", "revision 5"
const VERSION_MARKER =
  /(?:^|[^\p{L}\p{N}])(?:v|ver|version|versi[oó]n|vers[aã]o|rev|revision|revisi[oó]n)\.?\s*(\d+(?:\.\d+){0,3})(?=$|[^\p{L}\p{N}])/iu;
const ISO_DATE =
  /(?:^|[^\p{N}])((?:19|20)\d{2})-(0[1-9]|1[0-2])(?:-(0[1-9]|[12]\d|3[01]))?(?=$|[^\p{N}])/u;
const YEAR = /(?:^|[^\p{N}])((?:19|20)\d{2})(?=$|[^\p{N}])/u;
const MINIMUM_FAMILY_CHARACTERS = 6;

function fold(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase();
}

/** Reads the family and edition of a document title or file name. */
export function documentEdition(title: string): DocumentEdition {
  let text = fold(title.trim()).replace(FILE_EXTENSION, "");
  const versionMatch = VERSION_MARKER.exec(text);
  const version = versionMatch
    ? versionMatch[1]!.split(".").map((part) => Number(part))
    : null;
  if (versionMatch) text = text.replace(VERSION_MARKER, " ");
  let date: string | null = null;
  const isoMatch = ISO_DATE.exec(text);
  if (isoMatch) {
    date = [isoMatch[1], isoMatch[2], isoMatch[3]].filter(Boolean).join("-");
    text = text.replace(ISO_DATE, " ");
  } else {
    const yearMatch = YEAR.exec(text);
    if (yearMatch) {
      date = yearMatch[1]!;
      text = text.replace(YEAR, " ");
    }
  }
  const family = text
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/gu, " ");
  return { family, version, date };
}

function compareNumbers(left: number[], right: number[]): number {
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

/**
 * Orders two editions of the same family: 1 when `left` is newer, -1 when it
 * is older, 0 when they are the same edition, and null when they are not
 * comparable (different families, or no shared ordering key).
 */
export function compareEditions(
  left: DocumentEdition,
  right: DocumentEdition,
): -1 | 0 | 1 | null {
  if (
    left.family !== right.family ||
    left.family.length < MINIMUM_FAMILY_CHARACTERS
  )
    return null;
  if (left.version && right.version)
    return compareNumbers(left.version, right.version) as -1 | 0 | 1;
  if (left.date && right.date) {
    // A year and a full date of that same year are not ordered.
    if (
      left.date.length !== right.date.length &&
      (left.date.startsWith(right.date) || right.date.startsWith(left.date))
    )
      return null;
    return Math.sign(left.date.localeCompare(right.date)) as -1 | 0 | 1;
  }
  return null;
}

/*
 * Content evidence for an edition relation. A shared title family and an
 * ordering key are not enough: a year in a title often names the subject (an
 * event, a season, a report about that year) rather than an edition, and
 * "2014 elections" and "2018 elections" fold into one family. Two editions of
 * one document share most of their text, so a relation is proposed only when
 * their bodies overlap.
 *
 * Similarity is the Jaccard index of word 3-shingles over folded text, with
 * digit runs masked so that updated figures, dates and table values do not
 * count as different text. Both bodies are capped, so the cost is bounded and
 * the result is deterministic.
 */
const SHINGLE_WORDS = 3;
const MAXIMUM_COMPARED_WORDS = 20_000;
const FRONTMATTER_BLOCK = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u;
const WORD = /[\p{L}\p{N}]+/gu;
const DIGITS = /\p{N}+/gu;

/**
 * Minimum similarity for an edition relation. An explicit version marker is
 * the author declaring an edition series, so content only has to confirm it is
 * the same document, even after a substantial revision. A bare year or date
 * is ambiguous between the subject and the edition, so most of the text must
 * be shared.
 */
export const MINIMUM_EDITION_SIMILARITY = {
  version: 0.3,
  date: 0.5,
} as const;

function contentShingles(content: string): Set<string> {
  const words = (fold(content.replace(FRONTMATTER_BLOCK, "")).match(WORD) ?? [])
    .slice(0, MAXIMUM_COMPARED_WORDS)
    .map((word) => word.replace(DIGITS, "0"));
  const shingles = new Set<string>();
  if (words.length === 0) return shingles;
  const width = Math.min(SHINGLE_WORDS, words.length);
  for (let index = 0; index + width <= words.length; index++)
    shingles.add(words.slice(index, index + width).join(" "));
  return shingles;
}

/** Text similarity of two document bodies in [0, 1]; frontmatter ignored. */
export function editionSimilarity(left: string, right: string): number {
  const leftShingles = contentShingles(left);
  const rightShingles = contentShingles(right);
  if (leftShingles.size === 0 || rightShingles.size === 0) return 0;
  const [smaller, larger] =
    leftShingles.size <= rightShingles.size
      ? [leftShingles, rightShingles]
      : [rightShingles, leftShingles];
  let shared = 0;
  for (const shingle of smaller) if (larger.has(shingle)) shared++;
  return shared / (leftShingles.size + rightShingles.size - shared);
}

/** The similarity two comparable editions need for an edition relation. */
export function requiredEditionSimilarity(
  left: DocumentEdition,
  right: DocumentEdition,
): number {
  return left.version && right.version
    ? MINIMUM_EDITION_SIMILARITY.version
    : MINIMUM_EDITION_SIMILARITY.date;
}
