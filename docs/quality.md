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

### What each option adds

| Option                                | Result                                                                                                            | Default                             |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Reading the first ten passages        | On 109 questions with an answer, 105 in the first five instead of 99, and 1 wrong confirmation instead of 7 in 21 | On in the example and the team node |
| Search by meaning (vectors)           | The source document found for 34 of 34 questions, against 33 of 34 for an agent searching the files by hand       | Off; needs a local model            |
| Preference for concise documents      | The right document first for 20 of 32 questions instead of 17                                                     | On                                  |
| Translating the question              | The right document in the first ten for 22 of 26 questions instead of 16                                          | Off; needs a model                  |
| Entity graph (beta)                   | Passages found for questions that chain several documents: 53.8% instead of 50.7%                                 | Off, per base                       |
| Overview answers (beta)               | Declined to answer 17 of 36 broad questions; not recommended yet                                                  | Off, per base                       |
| Reordering with a larger model (BGE)  | A small gain in the first result at 2.6 times the time                                                            | Off                                 |
| Document relations in ordinary search | Worse order, so they are used for impact and navigation only                                                      | Not used to order                   |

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
- Search by image and the entity graph in Spanish have no result yet.

## Repeat it

The question sets are in `evals/` and the programs that run them in `scripts/`; the workflows of the repository run several on every change. The full records of every run, with their configuration, stay in the history of the repository at revision `6686abde5750`, under `docs/architecture/`.
