# ADR 0006 — One contract for the evidence of an answer

- Status: accepted
- Date: 2026-10-25

## Context

A search can find the right document and miss the passage. A model can quote only part of it, or read a relation backwards. And a rule that looks for digits rejects a passage that says "three" and accepts a number that belongs to something else. Lists of synonyms in each language do not fix this.

That a quote exists proves where it is from. It does not prove that it answers the question.

## Decision

`packages/retrieval` owns one contract for the evidence of a passage:

- what was asked, the value the model proposes, and whether it is a literal value or a yes or no;
- the exact position of the quote in the original, and of the value inside the quote.

A value is located only if it appears once. Unicode form, capitals and spaces may differ; nothing is translated, no words are turned into numbers and no part of an identifier counts as a match. A value that cannot be located, or that was altered, is refused.

The position is checked again against the passage being admitted, independently of the model that proposed it. A yes or no is marked as such, because the words need not be in the text.

Permission, revision, trust and lifecycle are resolved before any of this, and the contract cannot widen them. For a governed fact, the stored excerpt and its source must still match by hash; for plain text and Markdown the original bytes are read again.

## Consequences

- There is one implementation, without a switch to the previous one.
- AKP may decline more often when the answer is a paraphrase or is in another language. It is preferred to accepting a value nobody can point to.
- Whether the quote truly answers the question is still a judgement of the model, or of a person. See [answers with citations](../architecture/answer-pipeline.md).
