# Retrieval generality policy

AKP retrieval must work across vaults and domains. A failing question is an evaluation case, never an instruction to add its nouns, document identity, or paraphrase to generic runtime code.

## Product rule

- Do not add corpus-specific terms, named concepts, document IDs, paths, aliases, or question text to the generic query planner, retriever, reranker, support verifier, or ContextPacket admission logic.
- Do not tune a global threshold or add a branch because one question passes or fails. An observed case belongs in a generic fixture or a private local evaluation pack, with both answerable and adversarial non-answerable counterparts.
- Keep source-specific language in an explicit, versioned profile or source mapping when it is a property of that source. Such configuration must not grant support, truth, or authorization by itself.
- Ranking and similarity determine which authorized candidates to inspect; they do not establish answer support. `SUPPORTED` requires a specific admitted unit and inspectable passage that answers the query. A thematic match remains exploratory.
- Preserve authorization, scope, lifecycle, temporal truth, trust, exact-identifier, and quantitative/date boundaries independently of any semantic verifier.
- Do not enable an optional verifier, model, or reranker by default until a held-out, cross-domain evaluation demonstrates acceptable false acceptance, false abstention, citation precision, latency, degraded behavior, and rollback.

## Required evidence for a retrieval-quality change

1. Record the stage of failure: candidate generation, authorized shortlist, support decision, citation selection, or ContextPacket projection. Report the expected and actual `documentId + unitId`, not just a top-level status.
2. Evaluate answerable, unanswerable, contradictory, and same-vocabulary/wrong-relation examples. Include unseen topics, documents, paraphrases, and language pairs. Keep a held-out set separate by document and question family from development examples.
3. Compare retrieval recall before the support gate, correct-unit acceptance, precision of all admitted units, false acceptance, false abstention, cited-span correctness, and latency. State the corpus and configuration; a small synthetic set is a regression, not a general precision claim.
4. Keep private vault contents and local identifiers out of committed fixtures, diagnostics, and reports. Use structurally equivalent generic examples publicly and run the private set locally.
5. If a semantic verifier is proposed, run it in `SHADOW` first. Calibrate its decision and candidate coverage on the held-out set; preserve deterministic security and exact-fact gates. Promotion requires an explicit configuration decision and a reversible deployment plan.

## Static gate and existing code

`pnpm retrieval:generality:validate` is part of CI. It rejects new string, template, or regular-expression literals anywhere in the monitored query-heuristic modules: `packages/retrieval/src/support-verifier.ts`, `packages/retrieval/src/query-planner.ts`, `packages/retrieval/src/assertion-recall.ts`, `packages/retrieval/src/query-alpha.ts`, `packages/retrieval/src/words.ts`, `packages/retrieval/src/query-words.ts`, `packages/retrieval/src/quantities.ts`, `packages/retrieval/src/lexicon.ts`, `packages/retrieval/src/misspelling.ts`, `packages/retrieval/src/common-words.ts` and `packages/retrieval/src/words-by-length.ts`, including newly added declarations. The baseline records **existing** hand-written vocabulary so this policy can be adopted without disguising a behavior change as documentation. Removing baseline entries is encouraged. Adding entries requires an explicit architecture review and cross-domain evidence; a passing test on the motivating question is insufficient.

The current baseline also includes a document type (`decision-rule`) and a generic uppercase-acronym pattern. These describe repository structure and explicit entity identity, not a vault concept or an answer synonym. Neither permits a thematic catalog entry to become evidence for a yes/no relationship by itself.

### Words by their root, and figures by what they measure

The support verifier no longer has a table of concepts written by hand: 34 lists of stems and their names left the baseline with it. Such a list confuses words that start alike ("message" was a month, "imported" a cost), and each case that is narrowed leaves the next one waiting. Words are now compared by the root that the Snowball stemmer of their language gives (`packages/retrieval/src/words.ts`), and what a figure measures comes from the unit, currency and month names of CLDR through `Intl` (`packages/retrieval/src/quantities.ts`). ADR 0011 has the comparison.

What is left by hand is grammar and not subject matter: how a quantity is asked for in English and Spanish ("how many", "cuánto cuesta"), the numbers written in words, and the auxiliaries of a question. Those modules, the reading of a question (`query-words.ts`) and the dictionaries (`lexicon.ts`) are watched by the static gate like the rest.

The nine entries added to the verifier's baseline are not new words. They are the whole forms of relations it already knew by a stem ("defin" is now "definir").

**How a question asks, reviewed on its own.** The verifier took for a yes or no every question that did not begin with its asking word: one in six in Spanish ("¿En qué país...?", "¿De quién...?") and one in fourteen in English ("a gift from which company?"). Those are never confirmed by what the passage says. The asking words and the prepositions that go before them, both closed classes of the two languages, now tell them apart, by the written accent in Spanish and by where they stand otherwise. No noun, topic or phrase of a question is in those lists. On 1,190 questions of two public sets and as many passages that do not answer, half of them (by article) kept apart:

| Kept apart | Confirms the right one, before / now | Confirms the most alike of the others, before / now |
| ---------- | ------------------------------------ | --------------------------------------------------- |
| English    | 58.6% / 67.2%                        | 8.1% / 9.2%                                         |
| Spanish    | 49.4% / 58.9%                        | 4.5% / 6.0%                                         |

The other entries of `quantities.ts` are the words after which the thing counted ends ("how many miles _of_..."), thousands written with a space, and a year followed by a comma, which was not seen as a year.

### Structural table grammar

The baseline may include format-level literals required to interpret a versioned structural unit when the admission rule is independent of corpus nouns. GFM table support uses the `TABLE` unit type plus generic condition/situation and decision header roles only to bind cells from the same parsed row. Conditional support is restricted to eligible claim/rule/decision-rule documents, with one unambiguous condition column and one decision column. A decision-count heading or an interrogative decision cell is not a directive. A table role never establishes support by itself: the queried answer anchors must occur in the decision cell, the condition and decision must come from the same exact row, and a title cannot supply missing relation anchors.

This structural exception is covered by answerable and adversarial table cases across unrelated domains and languages. Metric tables remain non-supporting. It does not authorize adding query paraphrases, domain nouns, or answer synonyms to the baseline; those remain subject to query-conditioned verification and held-out calibration.

### Telling two languages apart

`lexicon.ts` names its two dictionaries by their codes (`es`, `en`) and reads only words made of letters. A language is told by the share of the words that one dictionary has and the other has not; no word of either is written by hand, and no topic is. [ADR 0011](../docs/adr/0011-words-roots-and-slips-in-search.md) (point 15) has the reasons, and [the measures](../docs/quality.md#asking-in-another-language-than-the-documents) are of 137 public questions in both languages and of a private shelf of books on another subject.

### Badly written words

`misspelling.ts` names keys that touch, letters that sound alike and the vowels: what a hand and an ear do, and no word. `common-words.ts` takes how common each word is from the vocabulary of a model, and `words-by-length.ts` only compares. The three are watched like the rest. They were measured on random searches with random damage, half of them kept apart ([ADR 0011](../docs/adr/0011-words-roots-and-slips-in-search.md), points 16 and 17).

### Assertion punctuation grammar

Question-only evidence cannot establish an assertion, including quoted or formatted questions and Unicode question marks. Sentence segmentation follows `Intl.Segmenter` and [Unicode sentence boundaries](https://www.unicode.org/reports/tr29/#Sentence_Boundaries). The baseline permits sentence/line boundary and punctuation literals for this structural rule; it does not add domain vocabulary. Actual declarative answers following a question remain eligible.

A capability phrase containing “without” is not, by itself, proof that the queried activity lacks a requirement. Viewing a report or simulating an activity may be possible without a component even when the actual activity requires it. Likewise, shared token prefixes do not establish entity identity. Such inferences require the queried predicate and component to be demonstrated; legitimate indirect positives remain in the measured semantic frontier until that proof exists.
The gate is deliberately narrow: a static scan cannot prove that an algorithm generalizes or that an innocuous literal is safe. A new helper module or changes outside the monitored modules can still evade it; retrieval heuristics therefore belong in the monitored modules rather than route handlers. Reviewers must apply the product rule to all retrieval-related code. The existing baseline is technical debt to replace with measured, query-conditioned evidence verification, not an approved dictionary to extend.

### Lexical query representation and recall isolation

Search columns drop accents (migration 140), and SQL drops them from the query
in the same way. Before that, the assertion recall query uses NFC, Unicode letter/number tokenization and locale-stable case
folding, preserving the indexed lexeme rather than borrowing the support
verifier's accent removal. These are representation rules, independent of
corpus concepts or question vocabulary. The baseline permits those three
format literals; no domain aliases or answer synonyms are added.

Recall-only matches must not replace a primary retriever's selected unit or
seed graph expansion. Leaf evidence units take precedence over their containing
sections/documents in lexical unit selection. Intent routing may add specialized
tools but retains an explicitly available vector retriever for retrieval intents;
`NO_RETRIEVAL_REQUIRED` remains empty and capability/scope checks remain authoritative.

### Source visibility and quote provenance

HTML comments parsed as Markdown HTML nodes are source metadata, not evidence.
The same source mask applies during chunking, deterministic admission and model
reader preparation. Masking retains every UTF-16 position and line ending;
inline, indented and fenced code remain literal examples. External verifier
spans intersecting a hidden comment are rejected at the admission boundary.
A quote spanning visible text on both sides of a comment is not represented as
a contiguous source quote. This follows [CommonMark HTML and code grammar](https://spec.commonmark.org/0.31.2/), not question vocabulary.
The baseline addition is solely the shared parser module import; no answer
aliases or corpus terms are introduced.

### Selected table values and column scope

A normalized table quote must map to the value characters actually selected,
not automatically to the whole row. Restated column headers provide scope,
not answer bytes. Core code may reconstruct a selected value's header from the
original table; it may not import an unselected cell's amount or date. Numeric
and date presence must be demonstrated by selected values, even when the header
contains digits. The existing quantity/date format checks are reused. This
source-mapping correction adds no question synonyms, domain concepts or global
threshold changes. Coordinate selection remains experimental until source-level
and semantic held-out measurements justify promotion.

### Per-query hybrid alpha (opt-in)

`packages/retrieval/src/query-alpha.ts` is a monitored module. It derives a
per-question weight between the exact/lexical and vector channels only from
character shapes: identifier tokens (letters with digits, a symbol joiner,
two or more capitals or a camelCase hump), spans in double quotes,
guillemets or backticks, number tokens and token count. Its baseline holds
eight format literals: NFC, the Unicode token and quote patterns, and the
letter, digit, capital and joiner classes. No word of any language, corpus
noun or question text is permitted. A weight moves by at most a factor of
two, so the setting reorders authorized candidates and never admits,
supports or authorizes one. It is off unless a knowledge base sets
`hybrid.adaptiveAlpha`; its effect has not been
measured on a sealed set.

The query router follows the same rule as before: intent may add graph, raw,
code or context-pack channels, but every retrieval intent keeps exact,
lexical and an available vector channel. `evals/generic/query-routing`
labels routing classes for `scripts/query-routing-evaluation.ts`.

### Bounded indexed-unit recall grammar (experimental)

The mandatory-term
`plainto_tsquery('simple', entireQuestion)` can exclude a relevant Markdown
`concept` unit even when it is indexed and authorized. The existing
`boundedAssertionRecallQuery` is intentionally restricted to claim/rule
documents; broadening that historical pathway would conflate evidence kinds.

The **opt-in** `boundedUnitLexicalRecallQuery` instead constructs a bounded
2-of-N `tsquery` over original question lexemes. At most eight distinct
Unicode tokens of 4–64 characters yield at most 28 parenthesized AND pairs;
this does **not** add synonyms, domain identifiers or inferred source facts.
Each matching **indexed unit** must satisfy one pair; separate sections of
the same document cannot supply the two required terms. Normal space, vault,
path, lifecycle, revision, trust, derived-truth and downstream SOURCE/Reader/
Writer controls continue to apply. The extra candidate pool is at most 32;
neither that pool nor BGE reranker scores have admission authority.

**Explicit four-literal baseline review:** the change to
`retrieval-generality-baseline.json` permits only the new stable telemetry
marker `lexical:bounded-unit-recall:` and three syntax fragments of the
generic pair-builder template (opening parenthesis, AND delimiter, closing
parenthesis); the existing NFC, Unicode token regexp, `en-US`
case fold and OR separator are reused. No examples, entity names, nouns,
aliases or question-specific rules are included in this baseline change.
The gate still rejects all other new literals in the monitored files.

The integration evidence is intentionally _development-only_: real
PostgreSQL with unrelated access-approval and observatory fixtures,
positive/negated/mere-topic passages in EN/ES, an across-units negative,
and an explicit path authorization restriction. The initial positive
regression failed before the opt-in and passed afterward. Its precision and
latency have not been measured, so the flag stays off by default. A passing
gate or these synthetic fixtures do not show that it helps.
