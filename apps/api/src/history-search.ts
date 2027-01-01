import {
  loadLexicon,
  rootsOf,
  SearchVocabulary,
  understandQuery,
  wordsOf,
} from "@akp/retrieval";
import { agentContentFloor } from "./agent-content-policy.js";
import type { actorOf } from "./auth.js";
import { authorizedVaultIds } from "./routes/knowledge.js";
import {
  readEmptyWords,
  readHistoryTexts,
  searchHistoryEntries,
  type HistoryEntrySummary,
  type HistoryReader,
  type Postgres,
} from "@akp/postgres";

/**
 * What somebody may read of the history: whole bases. An entry speaks of all
 * of a project, so whoever only reads a folder of it does not get it. A base
 * that sets a trust floor for agents keeps from them what others wrote here,
 * which nobody has approved.
 */
export async function historyReader(
  db: Postgres,
  actor: ReturnType<typeof actorOf>,
): Promise<HistoryReader | null> {
  if (!actor?.principalId) return null;
  const [{ vaultIds }, floor] = await Promise.all([
    authorizedVaultIds(db, actor, "knowledge:read", true),
    agentContentFloor(db, actor),
  ]);
  return {
    principalId: actor.principalId,
    vaultIds,
    onlyMine: !!floor?.minimumTrust && floor.minimumTrust !== "UNVERIFIED",
  };
}

const EXCERPT = 700;
/** Less than half of what is asked, and an entry speaks of something else. */
const LEAST_SHARE = 0.5;
const SHORTEST_START = 4;

export interface FoundInHistory extends HistoryEntrySummary {
  excerpt: string;
  /** Nobody has approved it: it is what somebody did and thought. */
  reviewed: false;
}

/** How a word begins whatever its ending: what it shares with its roots. */
function startsOf(word: string): string[] {
  const starts = rootsOf(word).map((root) => {
    let same = 0;
    while (same < root.length && root[same] === word[same]) same += 1;
    return word.slice(0, same);
  });
  const long = starts.filter((start) => start.length >= SHORTEST_START);
  return [...new Set([word, ...long])];
}

/** The stretch of an entry that has most of the words. */
function excerptOf(text: string, starts: readonly string[]): string {
  if (text.length <= EXCERPT) return text;
  const places = wordsOf(text)
    .filter(({ word }) => starts.some((start) => word.startsWith(start)))
    .map(({ at }) => at);
  let best = 0;
  let most = 0;
  places.forEach((from, index) => {
    let to = index;
    while (to < places.length && places[to]! < from + EXCERPT) to += 1;
    if (to - index > most) {
      most = to - index;
      best = from;
    }
  });
  const from = Math.max(0, text.lastIndexOf("\n", best) + 1, best - 120);
  return `${from ? "…" : ""}${text.slice(from, from + EXCERPT).trim()}${from + EXCERPT < text.length ? "…" : ""}`;
}

/** The entries whose words a question that found nothing is read against. */
const ENTRIES_READ = 1_000;

/** The entries of the history that speak of a question, however it is said. */
export async function findInHistory(
  db: Postgres,
  reader: HistoryReader,
  input: {
    /** The same question in several wordings. */
    queries: readonly string[];
    vaultId?: string | undefined;
    limit: number;
  },
): Promise<FoundInHistory[]> {
  const found = await entriesFor(db, reader, input);
  if (found.length) return found;
  const meant = await meantInHistory(db, reader, input);
  return meant.length
    ? entriesFor(db, reader, { ...input, queries: meant })
    : found;
}

/**
 * The questions with their slips corrected, only with words of the entries
 * this person may read. None when there was nothing to correct.
 */
async function meantInHistory(
  db: Postgres,
  reader: HistoryReader,
  input: { queries: readonly string[]; vaultId?: string | undefined },
): Promise<string[]> {
  const texts = (
    await readHistoryTexts(db, reader, {
      vaultId: input.vaultId,
      limit: ENTRIES_READ,
    })
  ).map((text) => new Set(wordsOf(text).map(({ word }) => word)));
  if (!texts.length) return [];
  const vocabulary = new SearchVocabulary(
    texts.flatMap((words) => [...words].map((word) => ({ word, count: 1 }))),
  );
  const isRealWord = await loadLexicon();
  const meant: string[] = [];
  for (const query of new Set(input.queries)) {
    const read = await understandQuery(query, {
      vocabulary,
      isRealWord,
      wordsInReach: async (words) =>
        new Set(words.filter((word) => vocabulary.has(word))),
      emptyWords: (words) => readEmptyWords(db, words),
      usesOf: async (words, beside) =>
        new Map(
          words.flatMap((word) => {
            const having = texts.filter((text) => text.has(word));
            if (!having.length) return [];
            const together = having.filter((text) =>
              beside.some((other) => text.has(other)),
            );
            return [
              [
                word,
                { passages: having.length, beside: together.length },
              ] as const,
            ];
          }),
        ),
      spellingsOf: async () => new Map(),
    });
    if (read.corrections.length) meant.push(read.query);
  }
  return meant;
}

async function entriesFor(
  db: Postgres,
  reader: HistoryReader,
  input: {
    /** The same question in several wordings. */
    queries: readonly string[];
    vaultId?: string | undefined;
    limit: number;
  },
): Promise<FoundInHistory[]> {
  const best = new Map<string, { found: FoundInHistory; share: number }>();
  for (const query of new Set(input.queries)) {
    const words = [...new Set(wordsOf(query).map(({ word }) => word))];
    const empty = await readEmptyWords(db, words);
    const told = words.filter((word) => word.length > 1 && !empty.has(word));
    const terms = (told.length ? told : words).slice(0, 40).map(startsOf);
    for (const { share, text, ...entry } of await searchHistoryEntries(
      db,
      reader,
      {
        vaultId: input.vaultId,
        terms,
        leastShare: LEAST_SHARE,
        limit: input.limit,
      },
    ))
      if (share > (best.get(entry.id)?.share ?? 0))
        best.set(entry.id, {
          share,
          found: {
            ...entry,
            excerpt: excerptOf(text, terms.flat()),
            reviewed: false,
          },
        });
  }
  return [...best.values()]
    .sort((left, right) => right.share - left.share)
    .slice(0, input.limit)
    .map(({ found }) => found);
}
