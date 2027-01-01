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

The same 3,680 paragraphs in English and Spanish, with 400 questions that were not used to tune anything, each asked in six ways, and with the settings each engine recommends. First result / among the first five, in per cent. The two rows of AKP are its own search; the others are each engine asked directly:

| Engine                            | As written | Without accents | One slip | Two slips | Key words | Key words, one slip |
| --------------------------------- | ---------- | --------------- | -------- | --------- | --------- | ------------------- |
| AKP before                        | 81 / 95    | 81 / 95         | 72 / 89  | 63 / 80   | 62 / 84   | 52 / 71             |
| **AKP now, roots and correction** | 85 / 97    | 85 / 97         | 83 / 95  | 82 / 95   | 66 / 86   | 65 / 84             |
| ParadeDB, roots                   | 88 / 96    | 87 / 96         | 74 / 86  | 56 / 74   | 68 / 85   | 47 / 66             |
| ParadeDB, roots and fuzzy         | 86 / 95    | 85 / 95         | 72 / 85  | 55 / 74   | 69 / 85   | 48 / 69             |
| OpenSearch, roots                 | 87 / 96    | 87 / 95         | 69 / 86  | 53 / 73   | 64 / 83   | 41 / 64             |
| OpenSearch, roots and fuzzy       | 81 / 95    | 81 / 95         | 79 / 94  | 79 / 94   | 57 / 82   | 58 / 79             |
| Meilisearch                       | 52 / 69    | 52 / 69         | 50 / 64  | 52 / 64   | 48 / 65   | 47 / 63             |
| Typesense                         | 21 / 22    | 21 / 22         | 19 / 22  | 17 / 21   | 41 / 47   | 38 / 44             |

Without slips the good engines are within three points of one another. With slips, matching words that look alike (fuzzy) lowers the questions that had none, and correcting the word first does not. A search engine of its own would also be a second store to keep in step, with the permissions of every document copied to it.

## Decision

1. **It stays in PostgreSQL.** No new service holds the documents.
2. **A word is looked for in every form the documents have of it.** The forms are those that share its Snowball root, Spanish or English, taken from the words of the index when the question arrives. Nothing is indexed again, and improving a rule needs no migration.
3. **The passages that speak of the question go first.** A long document can have every word of it spread over sections that have nothing to do with it. It went before the best passage; it now follows them, and that alone raised the first result from 81 to 87 of 100 in the questions used to tune.
4. **A slip is a word that is neither in what the person may read nor in a dictionary.** The nearest word of the documents takes its place, by letters missing, added, changed or swapped (one up to seven letters, two from eight), and among those near, the one used most beside the other words of the question. Hunspell's Spanish and English dictionaries keep a real word from being corrected: another one is only offered, and never for a word that only builds the question, such as "which".
5. **It is said.** `understood` gives the question as it was asked, as it was searched, and what else could be asked. `exactWords` searches letter by letter. What is quoted, what looks like code, and what has a figure is never touched.
6. **Suggestions while one writes** (`POST /v1/search/suggestions`) go on with the last word or correct it, and give documents by their name.
7. **Nothing is given away.** The list of words belongs to the whole base, but each word is checked against what the person may read before it is corrected to, offered or shown.
8. **A figure answers by what it measures.** Units, currencies and months, in both languages, come from CLDR through `Intl`. A price does not answer how long, and a figure of the question has to be in the passage.
9. **The list of concepts is gone.** Two words are the same when their root is. That a passage in the other language says the same is now for `alsoAs`, for the search by meaning and for the reader of passages, which measure it, and not for a table.
10. **What is read is a score, not a vote.** The reader of passages gave each a place, and that place counted as much as the one it was found at. For a few loose words no passage answers, the reader's places are chance, and they sank the good ones. Its margin is now added to the logarithm of the place found.
11. **Words and meaning keep joining by their places** (reciprocal rank fusion, constant 60). A smaller constant, other weights and joining by scores were measured on 1,599 questions: the best gained about one point, and joining by scores lost up to six for key words.

12. **Having every word is a vote of its own, for who types words.** Those passages are also a list by themselves, with the weight of the words. Joining by places forgets that a match was complete, so half of the words and a near meaning were worth more. Weights of 0.5, 1 and 1.5 for that list, and putting those passages first always, were compared: from 1 on they give the same. A question does not get that vote: in whole books its words are together in many passages that do not answer it, and it lost ten points in the first place. The weight of the words needs no new setting.

13. **The reader of passages is mDeBERTa v3, whole.** With the same right passages it confirmed about half as many wrong ones as the distilled XLM-R; its eight-bit version lost that. It costs 1.1 GB on disk, some 2 GB of memory and about a second for ten passages on a laptop processor. Its thresholds are its own: a change of model chooses them again.

14. **A place among the words is worth the share of the question it has.** Joining by places forgets how much matched: the first of those that share one word of six had the whole vote. Each word counts by how rare it is, those that no passage has included, and the ones that only build a sentence are left out. The share to the power of 0.5, 1, 1.5, 2 and 3, and a least share, were compared: all of them mend questions in another language, and the plain share is the simplest that does.

15. **A question is also asked in the language of the documents.** Telling two languages apart needs no model: the share of the words that only one of the two dictionaries has says it, for a question and for the words of an index. A small translator (OPUS-MT) runs here when the question is in neither of theirs. Joined by turns with the original, half of the places went to words that match by chance; so each way of asking has a say as large as its share in the languages of the documents. How much the documents use its words, to several powers, was compared and does no better, and would take places from another wording in the same language only for using rarer words. The question as it was asked is what decides whether a passage answers it.

16. **There is no fixed number of mistakes** (2026-12-31; it replaces the limits of point 4). Each mistake costs what it is worth: two letters swapped, a key beside, a letter doubled or one that sounds the same cost less than any other. A word is taken for the one with the least cost and the most use beside the other words of the question, which are read first when they are plain. Words with a space in the middle are put together, and those left halfway are finished. What is not clearly the likeliest is offered and not applied.
17. **A question is read in its own language.** A mistake in Spanish over documents in English was taken for an English word. How common each word is comes from the vocabulary of the E5 model, which is here already, kept to the words of the two dictionaries. The likelier language of the whole question is the one it is read in; when both are near, the other reading is offered. Without that model, only the words of the documents correct.

Words understood by their root, in per cent, over 1,854 random searches of two to four loose words kept apart from the 1,296 used to tune, with documents in one language. "Offered" counts what is only proposed. Before is what the limits of point 4 gave on the ones to tune:

| Damage to each search             | Same language, applied / with offered | The other language, applied / with offered |
| --------------------------------- | ------------------------------------- | ------------------------------------------ |
| None                              | 100 / 100                             | 99 / 99                                    |
| One mistake in every word         | 85 / 91                               | 74 / 81 (35 / 43 before)                   |
| Two mistakes in every word        | 62 / 78                               | 48 / 54 (21 / 29 before)                   |
| Three mistakes in every word      | 40 / 63                               | 25 / 35 (13 / 19 before)                   |
| A space inside a word             | 90 / 90 (71 / 74 before)              | 86 / 86 (66 / 66 before)                   |
| Up to two, and a word of nonsense | 79 / 87                               | 75 / 81 (57 / 61 before)                   |

It takes between 10 and 80 ms.

A language model was compared for the same work, on 192 damaged searches and 24 right ones that were not used to choose anything:

| Who corrects                                   | Words understood | Right searches left whole | Added time |
| ---------------------------------------------- | ---------------- | ------------------------- | ---------- |
| **The likeliest mistakes, as above**           | 65%              | 24 of 24                  | none       |
| A model of 4B by itself                        | 64%              | 22 of 24                  | 0.2 s      |
| A model of 9B, given the nearest words         | 73%              | 21 of 24                  | 0.8 s      |
| The above first, the 4B model for what it left | 70%              | 24 of 24                  | 0.2 s      |
| The above first, the 9B model for what it left | 72%              | 24 of 24                  | 0.8 s      |

By itself a model spoils searches that were right. Filling what was left it helps, and it takes 3 to 6 GB and a graphics card (2 to 4 s without one), so it is not part of AKP. An assistant that searches already reads what its person meant before it asks.

## Consequences

- The translator takes about half a second and, with one way loaded, some 300 MB of memory.
- A search by words takes 235 ms on those paragraphs, against 412 ms before. In a base of 18,400 passages in 18 documents, like a shelf of books, the words of a search take 0.3 s; they took 2.7 s until the ranking stopped unpacking what the question does not ask.
- The dictionaries take two seconds and some 40 MB when the API starts.
- The words of a base are read once per change of its index and kept in the memory of the API.
- The rules confirm fewer passages in the other language when the question comes without `alsoAs`.
- A trap that uses the words of the document still deceives the rules about half of the time; the reader of passages is what takes back those confirmations.
- New packages: `@orama/stemmers` (Apache-2.0), `nspell` (MIT), `dictionary-en` (MIT and BSD) and `dictionary-es`, used under the MPL-1.1 of its three licences.
