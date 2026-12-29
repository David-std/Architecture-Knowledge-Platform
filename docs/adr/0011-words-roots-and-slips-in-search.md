# ADR 0011 — Words by their root, slips forgiven, figures by what they measure

- **Status:** Accepted.
- **Date:** 2026-12-29.

## Context

Three faults of the search had one origin: words were compared by how they begin.

- The ranking by words cut each word at five letters, so that "contratos" would find "contrato". It also found "contraste" and "control". Over 20,000 words that rule brought 2.3 words of another family for each English word and 4.2 for each Spanish one.
- The check that says whether a passage answers had a list of concepts written by hand, each with the beginnings of its words. "message" was a month, "imported" a cost, and each case narrowed left the next one waiting.
- A word with a slip found nothing. With two slips in the question, the right passage was among the first five for 86 questions in 100, against 97 without slips.

Search without accents was already solved in the index (migration 140).

## Options compared

The same 3,680 paragraphs in English and Spanish and the same 400 questions, each asked in six ways, with the settings each engine recommends. First result / among the first five, in per cent:

| Engine                                 | As written | Without accents | One slip | Two slips | Key words | Key words, one slip |
| -------------------------------------- | ---------- | --------------- | -------- | --------- | --------- | ------------------- |
| AKP before                             | 87 / 96    | 87 / 96         | 73 / 87  | 67 / 83   | 67 / 86   | 47 / 70             |
| **Roots and correction in PostgreSQL** | 86 / 97    | 86 / 97         | 87 / 95  | 86 / 96   | 73 / 89   | 68 / 84             |
| ParadeDB, roots                        | 85 / 96    | 72 / 86         | 59 / 76  | –         | 68 / 87   | 42 / 67             |
| OpenSearch, roots                      | 82 / 95    | 68 / 84         | 53 / 73  | 35 / 60   | –         | –                   |
| OpenSearch, fuzzy                      | 78 / 95    | –               | –        | 58 / 82   | –         | –                   |
| Meilisearch                            | 61 / 76    | –               | –        | –         | –         | 52 / 67             |
| Typesense                              | 23 / 26    | –               | –        | –         | –         | –                   |

This table compares the ideas in a laboratory program, on the questions they were tuned with; what AKP itself does, before and after, on questions kept apart is in [quality](../quality.md). A search engine of its own would also be a second store to keep in step, with the permissions of every document copied to it.

## Decision

1. **It stays in PostgreSQL.** No new service holds the documents.
2. **A word is looked for in every form the documents have of it.** The forms are those that share its Snowball root, Spanish or English, taken from the words of the index when the question arrives. Nothing is indexed again, and improving a rule needs no migration.
3. **A slip is a word that is neither in what the person may read nor in a dictionary.** The nearest word of the documents takes its place, by letters missing, added, changed or swapped (one up to seven letters, two from eight), and among those near, the one used most beside the other words of the question. Hunspell's Spanish and English dictionaries keep a real word from being corrected: another one is only offered.
4. **It is said.** `understood` gives the question as it was asked, as it was searched, and what else could be asked. `exactWords` searches letter by letter. What is quoted, what looks like code, and what has a figure is never touched.
5. **Suggestions while one writes** (`POST /v1/search/suggestions`) go on with the last word or correct it, and give documents by their name.
6. **Nothing is given away.** The list of words belongs to the whole base, but each word is checked against what the person may read before it is corrected to, offered or shown.
7. **A figure answers by what it measures.** Units, currencies and months, in both languages, come from CLDR through `Intl`. A price does not answer how long, and a figure of the question has to be in the passage.
8. **The list of concepts is gone.** Two words are the same when their root is. That a passage in the other language says the same is now for `alsoAs`, for the search by meaning and for the reader of passages, which measure it, and not for a table.

## Consequences

- The dictionaries take two seconds and some 40 MB when the API starts.
- The words of a base are read once per change of its index and kept in the memory of the API.
- The rules confirm fewer passages in the other language when the question comes without `alsoAs`.
- A trap that uses the words of the document still deceives the rules about half of the time; the reader of passages is what takes back those confirmations.
- New packages: `@orama/stemmers` (Apache-2.0), `nspell` (MIT), `dictionary-en` (MIT and BSD) and `dictionary-es`, used under the MPL-1.1 of its three licences.
