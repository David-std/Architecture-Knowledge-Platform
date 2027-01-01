# ADR 0013 — A method for each size of project

- **Status:** Accepted.
- **Date:** 2026-12-30.

## Context

AKP is worth its cost for a product with a team. Many projects are smaller, and [ADR 0004](0004-core-product-scope-and-simplification.md) asks AKP to prove its value against a plain folder.

`akp init` copies one fixed template that was written without evidence for each of its parts. In a small trial it gave no advantage over a plain folder and cost 14% more. A structure is kept if each of its parts is backed by a reliable source or by a measurement, whether it ends up smaller or larger.

## What is known of each part

| Part                                                  | Evidence                                                                                                                                                                                                 |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Notes for the next conversation                       | [Measured](https://aclanthology.org/2026.emnlp-main.738.pdf), 181 handoffs and three models: 42 to 63% fewer tokens, 1 to 10 points more tasks solved                                                    |
| Rewriting the state instead of adding to it           | [Measured](https://arxiv.org/abs/2609.05441): 73% of the failures acted on an old value with the new one in sight                                                                                        |
| Short instructions, only with what cannot be guessed  | [Measured](https://arxiv.org/abs/2602.11988): no gain in general, and a cost. A [large gain](https://vercel.com/blog/agents-md-outperforms-skills-in-our-agent-evals) with facts the model does not know |
| Saying that the code holds when a rule contradicts it | [Measured](https://arxiv.org/abs/2610.30571): tests passed went from 89 to 100%                                                                                                                          |
| The parts of the system and their limits, in writing  | [One small experiment](https://arxiv.org/abs/2608.21747) in favour                                                                                                                                       |
| Decisions with what was left aside                    | [One small experiment](https://oreillyradar.substack.com/p/when-architecture-decisions-actually) in favour, 10 of 15 respected instead of 6                                                              |
| A few well written commands                           | [Measured](https://arxiv.org/abs/2602.12670) for commands in general: up to three for a task help most. Ours have not been measured                                                                      |
| Taking old versions out of sight                      | [Measured](https://arxiv.org/abs/2612.34047) that they are opened and do harm                                                                                                                            |
| Plans, and a place for originals                      | Experience of their authors, not measured                                                                                                                                                                |
| A log, a document with the rules, outputs and drafts  | None was found                                                                                                                                                                                           |

Nearly all of it is about code. For documents and research there is advice, and no measurement was found.

## Decision

1. **Three methods:** direct, organized folder and platform. Moving up adds files and moves none.
2. **Each project keeps the organization of its kind:** that of its language in code, that of its field in research. One in disorder is not moved: the state says which file is valid.
3. **The first method is a memory, and not another order for what exists.** Its template stays as it is: rules, state, decisions and a log. With 24 documents of a real project, 62,000 tokens in three rounds, a loose folder, this method and AKP answered 12 of 12 questions. Keeping this one took 435,000 tokens and a wiki 635,000, and neither saved any for each answer. A 9B model got 7 points of 24 with the loose folder, 8 with this method and 11 with the wiki. The diary that each conversation had left served for 6 of them, and 2 had their answer nowhere else. So `akp init` is for work that goes on over several conversations, and nobody is told to reorganize documents that fit in one reading.
4. **Fixed rules recommend, not a model,** and they have to be able to say that AKP is not needed.
5. **People do not count, what they do does.** Different permissions, approvals with their evidence, or several people changing the same knowledge at once lead to the platform.
6. **The first two are for what is outside the code.** Nine questions about a real program of some 110,000 tokens, with a large model, were answered right with the program alone, with three documents about it and with a wiki of thirty pages, at 23,700, 25,100 and 22,100 tokens each. Writing them took 328,000 and between 360,000 and 500,000. With a 9B model they got 7, 16 and 27 points of 54: what a large model writes helps a small one. A large program together with documents that are used again and again leads to the platform; either of them alone does not.
7. **No screen in the console.** Whoever opens it has AKP already.

## Consequences

- `akp recommend` does not advise a wiki under 60,000 tokens of documents, which is the size that was tried.
- The trials had up to 110,000 tokens, one run and one reader. They tell large differences only.
- Nothing enforces the rules of a folder: it depends on assistants following instructions.
