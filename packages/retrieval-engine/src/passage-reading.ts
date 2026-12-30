import type { SearchHit } from "@akp/contracts";
import { recordProviderActivation } from "@akp/observability";
import { isFoundByPicture } from "./visual.js";
import {
  askedForByName,
  readablePart,
  type PassageReader,
} from "@akp/retrieval";

/** How many of the best placed passages are read. */
export const PASSAGES_READ = 10;
/**
 * A margin under this holds a confirmation back. Chosen on 130 questions of a
 * real course: wrong confirmations fell from 7 to 1 of the 21 without answer.
 */
const CONFIRMING_MARGIN = -8;
/**
 * How much what was read weighs against the place where it was found: with
 * this, some 20 points of margin are worth the first place against the third.
 * Chosen on 400 public searches and confirmed on another 400 (docs/quality.md).
 * The margin itself counts, not only which one is highest: where nothing
 * answers, as for a few loose words, the margins are close and the order
 * found stands.
 */
const READING_WEIGHT = 0.05;

export const PASSAGE_READER_UNAVAILABLE_WARNING = "PASSAGE_READER_UNAVAILABLE";

export interface PassageReading {
  /** The hits, best first. */
  order: SearchHit[];
  /** Those whose confirmation stands. */
  confirmed: ReadonlySet<SearchHit>;
  warnings: string[];
  /** How many passages were read. */
  read: number;
}

/**
 * Reads the best placed passages with the question and orders them by the
 * place each was found at and by how well it answers. It also holds
 * back what the support check confirmed in a passage where no answer is read,
 * and what nobody read. It never confirms anything itself. A reader that
 * fails leaves everything as it was, and says so.
 */
export async function readPassages(
  reader: PassageReader | undefined,
  input: {
    question: string;
    /** The question in other words, to find the stretch to read. */
    alsoAs?: readonly string[] | undefined;
    order: readonly SearchHit[];
    confirmed: ReadonlySet<SearchHit>;
    /**
     * Whether a model already read and confirmed them, quoting the answer:
     * this reader, a smaller one, then only orders.
     */
    alreadyRead?: boolean;
  },
): Promise<PassageReading> {
  const { question, order, confirmed } = input;
  const asFound = { order: [...order], confirmed, warnings: [], read: 0 };
  const read = order
    .slice(0, PASSAGES_READ)
    .map((hit, found) => ({ hit, found }))
    // The answer of a picture is not in its text: it is not judged by it.
    .filter(
      ({ hit }) => !askedForByName(hit, question) && !isFoundByPicture(hit),
    );
  if (!reader || !read.length) return asFound;
  let margins: number[];
  recordProviderActivation("nli-qa", "local-multilingual-qa", "SELECTED");
  try {
    margins = await reader.read(
      question,
      read.map(({ hit }) =>
        readablePart(hit.title, hit.excerpt, [
          question,
          ...(input.alsoAs ?? []),
        ]),
      ),
    );
    if (margins.length !== read.length)
      throw new Error("PASSAGE_READER_SIZE_MISMATCH");
  } catch {
    recordProviderActivation("nli-qa", "local-multilingual-qa", "FAILED");
    return { ...asFound, warnings: [PASSAGE_READER_UNAVAILABLE_WARNING] };
  }
  const marginOf = new Map(
    read.map(({ hit }, index) => [hit, margins[index]!]),
  );
  const weight = ({ hit, found }: (typeof read)[number]) =>
    READING_WEIGHT * marginOf.get(hit)! - Math.log(found + 1);
  const ranked = [...read].sort(
    (left, right) => weight(right) - weight(left) || left.found - right.found,
  );
  // What was asked for by its name keeps its place; the rest share theirs out.
  const placed = [...order];
  read.forEach(({ found }, index) => {
    placed[found] = ranked[index]!.hit;
  });
  return {
    order: placed,
    confirmed: new Set(
      [...confirmed].filter(
        (hit) =>
          input.alreadyRead ||
          askedForByName(hit, question) ||
          (marginOf.get(hit) ?? -Infinity) >= CONFIRMING_MARGIN,
      ),
    ),
    warnings: [],
    read: read.length,
  };
}
