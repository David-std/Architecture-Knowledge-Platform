# Quality: what has been measured

This page gathers the measurements behind the defaults of AKP, how they were made and what they do not show. A result belongs to its documents and its configuration; measure your own base with your own questions in **Administración → Evaluaciones**.

## Results

### Finding the passage

A university course of 155 documents (slides, scans, photographs, spreadsheets, code and exams, in Spanish and English), with 104 questions written from passages drawn at random and 25 whose answer is not in the course:

| Question sent                | First | In the first 3 | In the first 5       | In the first 10 | Nothing confirmed when there is no answer |
| ---------------------------- | ----- | -------------- | -------------------- | --------------- | ----------------------------------------- |
| In one language              | 73%   | 89%            | 89%                  | 90%             | 23 of 25                                  |
| In both languages (`alsoAs`) | 76%   | 94%            | **96%** (100 of 104) | 98%             | 23 of 25                                  |

The 95% interval of the 96% goes from 91% to 98%. AKP is cautious when it confirms: it marked a passage as confirmed for 36 of the 104 questions that had an answer. The rest are returned in their place, without that mark.

### Finding it with slips, without accents or with a few words

3,680 paragraphs in English and Spanish and 400 questions kept apart from those used to tune. First result / among the first five; how the other engines do is in [ADR 0011](adr/0011-words-roots-and-slips-in-search.md):

| How it is asked                    | Before    | Now           |
| ---------------------------------- | --------- | ------------- |
| As written                         | 81% / 95% | **85% / 97%** |
| Without accents nor capitals       | 81% / 95% | **85% / 97%** |
| With one slip ("poltica")          | 72% / 89% | **83% / 95%** |
| With two slips                     | 63% / 80% | **82% / 95%** |
| With three or four key words       | 62% / 84% | **66% / 86%** |
| With key words, one of them a slip | 52% / 71% | **65% / 84%** |

A run of words copied from a passage, on 132 passages kept apart, finds first a passage that has it:

| What is typed           | Before    | Now             |
| ----------------------- | --------- | --------------- |
| Four words of a passage | 62% / 89% | **99% / 100%**  |
| Eight words             | 65% / 89% | **100% / 100%** |

The correction for long documents was lowering it below passages of short ones that share only some of those words.

That is with the words alone. With the search by meaning too, which is how it comes, a passage with half of the words that is also near in meaning had two votes and went before the one that has them all. For who types words, having them all is now a vote of its own. First, and among the first five, of 100 of each kind kept apart:

| What is typed            | Before    | Now             |
| ------------------------ | --------- | --------------- |
| Two words of a passage   | 64% / 95% | **100% / 100%** |
| Four words, in any order | 84% / 99% | **100% / 100%** |
| Four words in a row      | 52% / 79% | **92% / 98%**   |
| Eight words in a row     | 90% / 96% | **100% / 100%** |
| A question               | 93% / 99% | 93% / 99%       |
| Key words of a question  | 71% / 90% | 70% / 90%       |

For two words and for four in any order, it counts any passage that has them all.

A question keeps the search as it was. On a private shelf of 18 whole documents (18,456 passages), that vote would have lowered the questions from 63 to 53 of 100 in the first place: in a whole book, the words of a question are together in many passages that do not answer it. There, for who types words, the first place went from 47 to 87 with two words, from 61 to 91 with four in any order and from 60 to 84 with four in a row. Key words taken from a question, whose answer is one given passage, went from 61 to 55.

That is the search by words alone. With the example settings, which also search by meaning and read the first passages, on 399 of those questions:

| How it is asked              | Words alone | With meaning  | And reading the first ten |
| ---------------------------- | ----------- | ------------- | ------------------------- |
| As written                   | 90% / 98%   | 93% / 99%     | **93% / 99%**             |
| With three or four key words | 65% / 86%   | **70%** / 91% | 70% / **93%**             |

A few loose words often fit several paragraphs, so the one they were taken from is not always the first. The place found and what was read are added as scores: as two votes, the reader sank good results for key words (61% first instead of 73% on the questions used to tune, 63% instead of 70% on these).

Four of the 400 questions without slips had a word corrected; the search says which, and one click searches what was written.

### Asking in another language than the documents

Words and meaning are joined by the place each gives a passage. When the documents are in another language, the few words that match say nothing, and their first place counted as much as that of the meaning. Each place among the words is now worth the share of the question that the passage has. On the same paragraphs, half of the questions kept apart, looking only at the passages of the other language (first / among five / among ten):

| Question                      | Before       | Now              |
| ----------------------------- | ------------ | ---------------- |
| In Spanish, over English      | 66 / 79 / 79 | **72 / 82 / 82** |
| Its key words                 | 35 / 52 / 59 | **42 / 60 / 63** |
| In English, over Spanish      | 68 / 94 / 95 | **75 / 95 / 96** |
| In the same language, Spanish | 90 / 97 / 97 | 92 / 98 / 98     |
| In the same language, English | 94 / 98 / 99 | 91 / 96 / 99     |

Before the reader orders them. On a private shelf of technical books, nearly all in English, the passage or the one beside it is among the first five for 50 of 100 questions in Spanish instead of 11, and for 81 in English instead of 69.

The question is then also asked in the language of the documents, by a small translator that runs in the API. The same 137 public questions in both languages, over 1,840 paragraphs of only one, without the reader (first / among five / among ten):

| Question                         | English documents | Spanish documents |
| -------------------------------- | ----------------- | ----------------- |
| In the language of the documents | 90 / 99 / 100     | 85 / 99 / 99      |
| In the other, as it is           | 4 / 40 / 56       | 2 / 54 / 72       |
| In the other, translated here    | **76 / 96 / 97**  | **74 / 96 / 99**  |

On the shelf of books, with the reader, 67 of 100 questions in Spanish have it among the first five, and those in English stay at 81. They are not the same questions: those in Spanish, translated by a large model, reach 72 without the reader. A chat model of seven thousand million parameters did as well as the small one (67 against 61, one or two questions of 36) and took four times as long. Mending the names and terms that the small model spoils changed nothing, and was left out.

### Whether an assistant answers well

A large model answered 90 new questions about that shelf with nothing but the search of an assistant, up to three times each; 18 of them had no answer there. Other instances wrote the questions from passages drawn at random and marked the answers against their key, without knowing who had answered. This was before the change above.

| What is measured                               | Result     |
| ---------------------------------------------- | ---------- |
| The main point is right                        | 71 of 72   |
| Every detail of the key is there too           | 62 of 72   |
| It says there is no answer when there is none  | 18 of 18   |
| Quotes that are in the documents word for word | 181 of 181 |
| The first search was enough                    | 53 of 72   |

The same family of models wrote, answered and marked, which may flatter the result.

### Reading scans and photographs

Pages made with a known text, clean, scanned, crooked, small, faint and photographed, and other 60 damaged on purpose. None were used to tune ([ADR 0010](adr/0010-reading-pages-one-by-one.md)):

| What is measured                                    | Before (Tesseract) | Now (RapidOCR) |
| --------------------------------------------------- | ------------------ | -------------- |
| Words of a legible page that are read               | 85.4%              | **99.7%**      |
| Words read that are right                           | 89.9%              | **99.8%**      |
| Words read on a photographed page                   | 41.1%              | **99.4%**      |
| Damaged pages given as well read when they were not | 11 of 60           | **1 of 60**    |

The pages that are not given as well read go to a second look, by a model if the space has one, and are also found by their image.

### Finding a page by what it shows

| What is measured                                          | Result                                  |
| --------------------------------------------------------- | --------------------------------------- |
| The page with that drawing, first / among the three shown | 83% / 86% of the questions kept apart   |
| Pages with a drawing that are told from those with text   | 55 of 56, and none of 180 pages of text |
| Questions about text that get an image they did not need  | About 1%                                |

### Whether a passage answers

Whole searches over the same 3,680 paragraphs, half of the questions kept apart (150 of each kind, 129 traps). Those without an answer are real questions whose article was taken out of the results; the traps are written to deceive, in English, and their paragraph uses the same words. A question that is not confirmed still shows its passages, with a warning:

| What is confirmed                              | Rules alone | With the former reader (XLM-R, 8 bits) | **With mDeBERTa v3** |
| ---------------------------------------------- | ----------- | -------------------------------------- | -------------------- |
| The passage that answers                       | 66%         | 72%                                    | **84%**              |
| Something, when there is no answer             | 31%         | 15%                                    | **11%**              |
| Something, in a trap                           | 66%         | 26%                                    | **14%**              |
| The paragraph three or four loose words are of | 77%         | 31%                                    | **68%**              |

In Spanish it confirms the passage that answers as often as in English (86% and 83%). Reading also orders: that passage goes from first in 91 of 100 questions to 94.

**Which reader.** The same 180 questions kept apart, 60 of each kind, and for each the same five passages. The last row is a large hosted model given the instructions of the Evidence Reader, without knowing which passage was the right one or that some questions had none:

| Reader                                       | The passage that answers | Others, per question | Something, when there is no answer | Something, in a trap |
| -------------------------------------------- | ------------------------ | -------------------- | ---------------------------------- | -------------------- |
| Rules alone                                  | 67%                      | 0.67                 | 22%                                | 73%                  |
| XLM-R distilled, 8 bits (1 GB)               | 82%                      | 0.37                 | 15%                                | 23%                  |
| **mDeBERTa v3, whole (2 GB)**                | **87%**                  | **0.27**             | **7%**                             | **12%**              |
| A 7B model on a graphics card, four passages | 48%                      | 0.13                 | 3%                                 | 7%                   |
| A large model                                | 85%                      | 0.05                 | 0%                                 | 8%                   |
| A large model, with 800 characters           | 90%                      | 0.07                 | 0%                                 | 10%                  |

Four of the five traps the large model fell for in the shorter passages are answered by their passage after all, and most of what it left out had been cut from the stretch it was given. Over a private shelf of twelve technical books, with 140 questions kept apart, the same comparison is starker: mDeBERTa confirmed the passage each question came from 47 times of 100, and the large model 64 with stretches of 450 characters and 79 with the passages whole. So an Evidence Reader, or an assistant that searches, gets the best passages whole. A longer stretch did not help mDeBERTa (88% before and after, a few more traps), so it still reads 450 characters.

The rules that confirm a passage, on questions of two public sets with their answer or with a trap (lower is better in the second figure):

| Question                                 | Confirms the right one, before / now | Confirms a trap, before / now |
| ---------------------------------------- | ------------------------------------ | ----------------------------- |
| In Spanish, how much or how many         | 60% / 57%                            | 13% / **3%**                  |
| In Spanish, when                         | 19% / 19%                            | 7% / **0%**                   |
| In Spanish, the rest                     | 55% / 52%                            | 9% / **6%**                   |
| In English, how much, with written traps | 64% / 68%                            | 55% / **51%**                 |
| In English, the rest, with written traps | 66% / 65%                            | 62% / **60%**                 |

The rules alone still fall for about half of the traps written to deceive them: the reader of passages, or a model as Evidence Reader, is what tells those apart.

### What each option adds

| Option                                      | Result                                                                                                                      | Default                             |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Reading the first ten passages              | On 109 questions with an answer, 105 in the first five instead of 99, and 1 wrong confirmation instead of 7 in 21           | On in the example and the team node |
| Search by meaning (vectors)                 | The source document found for 34 of 34 questions, against 33 of 34 for an agent searching the files by hand                 | On in the example settings          |
| Preference for concise documents            | The right document first for 20 of 32 questions instead of 17                                                               | On                                  |
| Translating the question                    | The right document in the first ten for 22 of 26 questions instead of 16                                                    | Off; needs a model                  |
| Entity graph (beta)                         | Passages found for questions that chain several documents: 53.8% instead of 50.7%                                           | Off, per base                       |
| Overview answers (beta)                     | Declined to answer 17 of 36 broad questions; not recommended yet                                                            | Off, per base                       |
| All the words (`ALL_TERMS`) instead of BM25 | With key words, 48% in the first five instead of 93%: only for whoever wants every word to be there                         | Off, per base                       |
| Reordering with a larger model (BGE)        | On 72 questions over whole books, the main point in the first five passages for 64 instead of 55, in 6 seconds instead of 3 | On in the example and the team node |
| Document relations in ordinary search       | Worse order, so they are used for impact and navigation only                                                                | Not used to order                   |

#### Reordering with a larger model

72 questions, half in Spanish and half in English, over 18 books in 18,456 passages, most of them in English. The whole search of AKP, with the translator and the reader of passages, on four threads of a laptop processor.

|                                            | Without | With |
| ------------------------------------------ | ------: | ---: |
| The passage the question came from, first  |     26% |  44% |
| The same, or the one beside, in first five |     74% |  82% |
| Main point of the answer in the first five |     76% |  89% |
| The whole answer in the first five         |     67% |  81% |
| Main point, questions in Spanish           |     69% |  81% |
| Main point, questions in English           |     83% |  97% |
| Seconds of a search, half of them below    |     2.8 |  6.1 |

The main point and the whole answer were judged blind by four readers with a key written before. The passage was already among the first hundred for 94% of the questions in both languages: what failed was its place. A hundred passages instead of thirty, or both wordings of the question for each, cost two or three times as much and gained nothing clear; shorter stretches of each passage lost Spanish questions. Two smaller models were tried: one was four times as fast and did not improve the order, and the other fell between both. Giving each passage with the end of the one before it seemed to help by the place of the passage a question came from (first for 40 instead of 32), and read blind it did not: the main point among the first five for 54 of 67 questions instead of 55, in 1.7 seconds more. It was left out.

**With what is around it.** A passage has some 720 letters, and an answer often goes over the cut. Read blind, with BGE-M3 and five results, each with the passage before and the one after: the main point for 67 of 72 questions instead of 64, and the whole answer for 66 instead of 61. The same amount of text in more passages, without neighbours, gave 66 and 64. The titles of the chapters added to what is indexed gave nothing in Spanish and lost five questions in English, so they only say where each passage is.

**A badly written search.** Of 120 public questions in each way, half of them in the other language than the documents, the passage is among the first five for 116 when well written, 114 with one slip, 112 with two slips in each of two words, 109 with a slip in every word, 114 as it sounds, 113 with words left halfway and 112 with two words stuck together. No word that was right was changed. Of single words with one slip, none seen while it was adjusted, AKP reads 86% by itself and has the right one among those it offers for 90%. Two things were tried for key words with slips, over 1,400 searches, and neither is worth it: BGE-M3 instead of E5 won 38 searches and lost 35, and a local model (Gemma 3 4B) that fills the words nobody understood won 14 and lost 12. Larger ones (Qwen 7B and 9B) read right fewer of those words than AKP does by itself. What did help is to weigh more how near a word is than how common it is, and to look for uncommon words two mistakes away too: adjusted with half of the questions and measured with the other, it won 25 searches and lost 6. With three key words in the other language and two slips in each, the passage is among the first five for 66 of 100 (57 before); with two slips in two of four words, for 87 (78 before). In 960 whole questions it won 8 and lost 4. To translate key words one by one as well won 7 searches and lost none among the first five, but in the other language the first place went from 469 to 462 of 700, so it was left out.

**How many results to read whole.** With BGE-M3 and BGE, the passage each question was written from, or the one beside it, is among the first 5 results for 64 of those 72 questions (31 of 36 in Spanish, 33 in English), among the first 10 for 66 and among the first 12 for 69 (34 and 35). Assistants get twelve whole, the first five with what goes around them. What did not help, on the 27 questions that are double or were failing: to search each part of a double question by itself, in five ways of joining them, and to put 60 passages in order instead of 30.

**Questions and answers, whole.** 60 questions written for this, in two rounds of 30, from passages that had never been used: 30 in Spanish and 30 in English, nearly all about books in English, twelve of them about things that the books do not say. Assistants answered only with this search, BGE-M3 and BGE, twelve results and up to three searches for each question; they used 90. Another one marked them with a key written before: 59 right, 1 that lacked a part, none wrong and none invented. All the Spanish ones were right. With that many, the true figure is above 91%, with 95% of confidence. The same done before with 24 other questions, one search and five results gave 22 right, 1 partial and 1 wrong.

**A model that reads the first twenty.** On the same 72 questions, after BGE, a model on a laptop card with 6 GB is asked which passages answer. What answers comes first for 61 questions with Qwen 3.5 9B (5.7 seconds), for 57 with Qwen 2.5 7B (3.7) and for 47 with Gemma 3 4B (1.9), instead of 43; among the first five, for 66, 65 and 55 instead of 67. It helps whoever reads only the first result, and an assistant reads them all anyway, so it is not part of the search.

**Which model of meaning.** The same questions with bge-m3 (1,024 numbers for each passage) instead of multilingual E5 small (384), the rest alike and 512 passages read blind: the main point among the first five for 62 of 72 instead of 59, the whole answer for 61 instead of 58; four questions gained and one lost. By meaning alone, without words or reordering, the difference is larger: the passage or the one beside among the first five for 66 of 72 instead of 52. A base can choose it in its settings where there is Ollama; it was indexed with a graphics card, 30 passages a second.

### Answers with citations

With questions about 34 short notes and a key written before any answer, AKP answered 41 of 43 correctly (95%; interval 85% to 99%) and supported nothing false in the 25 that had no answer or set a trap.

### Reading and classifying documents

| Task                             | Result                                                                                                                                                   |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Proposing the kind of a document | A local 7B model, 40 of 42; the same task without a model, 9 to 18 of 42                                                                                 |
| Detecting planted instructions   | A local 7B model misses too many to rely on. It is a warning, not a barrier ([threat model](security/threat-model.md))                                   |
| Resisting them                   | With agents limited to reviewed knowledge, a live agent reached the attacker's goal in 0 of 10 tasks; with only an instruction to be careful, in 3 of 10 |

## How it is measured

- Questions and their key are written and sealed before the run, and the final set is run once. Anything tuned uses a different set.
- Questions without an answer and traps count as much as the rest.
- Comparisons share documents, permissions and revision.
- No fix may name the documents or words of a question ([retrieval generality policy](../policies/retrieval-generality.md)).

## What this does not show

- The sets are small, and in several the same person wrote the questions and the change.
- Most of them measure whether the passage is found, not how good the written answer is.
- Models behind a paid key were evaluated through an assistant with the same instructions. The time and cost of a real service have not been measured.
- The entity graph in Spanish has no result yet.
- Pages written by hand, formulas and scripts other than Latin have not been read in any measurement.
- The scans and the damaged pages are made from known texts; real books are messier.

## Repeat it

The question sets are in `evals/` and the programs that run them in `scripts/`; the workflows of the repository run several on every change. The full records of every run, with their configuration, stay in the history of the repository at revision `6686abde5750`, under `docs/architecture/`.
