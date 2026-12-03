# Retrieval and source-cited answer pipeline

This note describes how AKP retrieves approved knowledge and answers a question with citations today. It replaces the two S2 planning diaries (the native retrieval core plan and the retrieval consolidation plan), which are kept in the [archive](archive/README.md) together with the other dated S2 narratives. The measured evidence and its history are in the [experiment ledger](s2-semantic-experiments-and-integration-ledger.md), sections 138–140; the decision for every S2 module, flag and document is in [S2 technique disposition](s2-technique-disposition.md).

## Request path

1. **Authorization.** `POST /v1/search`, `POST /v1/context` and `POST /v1/answer` resolve one authorized retrieval scope per request: the actor's space, vaults, path prefixes and SOURCE read grants. Every later step stays inside that scope.
2. **Retrieval channels.** One retrieval engine (`queryKnowledge`) runs the channels the plan and the index allow: exact identifiers, Okapi BM25 over authorized knowledge units (k1 1.2, b 0.75, OR-ed terms; `AKP_LEXICAL_BM25_ENABLED=false` falls back to the all-terms query, and a request may choose with `lexicalRanking`), multilingual E5 vectors when a vector generation is active (`AKP_VECTOR_ENABLED`), graph and community channels, and code when a project is selected.
3. **Fusion and ordering.** Weighted reciprocal rank fusion combines the channels; a knowledge base can set the fusion and each channel's weight (`hybrid` in its retrieval settings), optionally scaled per question from its form (`hybrid.adaptiveAlpha`: identifier tokens, quoted phrases and numbers favour exact words, a long question without them favours meaning), and responses report what ran. An optional local BGE cross-encoder (`AKP_BGE_RERANK_ENABLED`, up to `AKP_BGE_RERANK_MAX_CANDIDATES` candidates, default 4) reorders only the leading candidates; rank never grants support. `AKP_MODEL_WARMUP` loads the embedding and reranking models when the API starts.
4. **Answerability.** Search reports which hits it admits as evidence: deterministically by default, or through the configured verifier or LAYERED admission pipeline (`AKP_EVIDENCE_VERIFIER_MODE`). Context packets use the same decision.
5. **Answer (opt-in, `AKP_ANSWER_ENABLED=true`).** `/v1/answer` calls Search with the caller's own credentials, then builds the Writer context: the leading document (the one holding the best-ranked passage) expanded to its sections in document order and labelled with its source path, followed by the other top passages. The Writer is either a local Ollama model pinned by digest (`AKP_ANSWER_WRITER_PROVIDER=ollama`, `AKP_ANSWER_WRITER_MODEL`, `AKP_ANSWER_WRITER_DIGEST`, optional `AKP_ANSWER_WRITER_TIMEOUT_MS`) or a hosted Anthropic model (`AKP_ANSWER_WRITER_PROVIDER=anthropic`). `AKP_ANSWER_PROMPT_GUIDANCE=SOURCE_ATOMIC_V2` adds an answerability check to the Writer prompt: a relationship the source states directly answers a question worded differently or asked in another language, while any requested actor, date, quantity or condition the source does not state still abstains. The default is `BASELINE`.
6. **Citation contract.** `@akp/retrieval` freezes the exact Writer request (`freezeAnswerWriter`, `freezeExactWriterRequest`) and validates the reply (`observeAnswerWriter`): every statement must cite one of the supplied passages, and each citation binds to an exact UTF-16 span of the approved document revision. When the Writer abstains on mixed context, one focused retry runs on the leading document alone, under the same contract.
7. **Post-inference re-check.** Authorization and document revisions are resolved again after inference. Any change returns 409 with no answer text. Responses carry per-stage timings without question, passage or answer text.

## Module owners

| Concern                                                          | Owner                                                                                            |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Scope resolution and post-inference re-check                     | `apps/api/src/retrieval/authorized-scope.ts`, `scope-policy.ts`                                  |
| Retrieval engine and index readiness                             | `apps/api/src/retrieval/query-knowledge.ts`, `index-readiness.ts`, `answerability-assessment.ts` |
| HTTP adapters                                                    | `apps/api/src/routes/search.ts`, `context.ts`, `answer.ts`                                       |
| Ranking, fusion, answerability, packet assembly, Writer contract | `@akp/retrieval` (`answer-writer.ts`, `answer-writer-request.ts`, `answerability.ts`, `rrf.ts`)  |
| Writer providers                                                 | `apps/api/src/answer-writer-ollama.ts`, `apps/api/src/answer-writer-anthropic.ts`                |
| Lexical BM25 vectors                                             | migration `096_knowledge_unit_bm25_vector.sql`                                                   |
| Offline scoring, review custody and replay                       | `@akp/evaluation` and `scripts/evaluation/`                                                      |

Each retrieval channel still builds its SQL inside `query-knowledge.ts`; moving it to `@akp/postgres` is the next decomposition slice, described in the [runtime hygiene inventory](runtime-hygiene-inventory.md).

## Measured quality

On the 200-question development set (frozen answer key written before any system output), the pipeline answers 122 of 129 answerable questions correctly, with 2 false supports out of 59 unanswerable or trap questions. On the 72 never-used reserve questions it answered 41 of 43 answerable questions correctly (95.3%, Wilson 95% interval 0.845–0.987) with 0 false support out of 25. These runs used a single model grader over model-generated questions on 34 short notes; S2 release gates are unchanged.

## Retired paths

The source-discovery evaluation route, the reviewed-SOURCE proposition and Writer audit routes, their `AKP_S2_*` flags, the `/v1/context` evaluation knobs and the SECTION candidate shadow were retired once `/v1/answer` covered the journey. The changelog lists every removed route, flag and renamed setting under its upgrade notes.
