# ADR 0005 — Several languages, untrusted sources and proposed kinds

- Status: accepted
- Date: 2026-10-25

## Context

A team asks in Spanish about documents in English, and the other way round. It should not have to sort its documents by language or choose one before searching.

A document is also a way in. A text with the right signature and an exact quote may still be false, out of date or written to give orders to an agent. And knowing what kind of document something is says nothing about whether it is true.

## Decision

**Language is information, not a filter.** The original is kept as it is, with its exact positions. The question is always searched as it was written. Other phrasings (a configured translator, or the ones an assistant sends) are added to it under the same permissions and revision, and never replace it. Quotes stay in the language of the document.

**What a document says gives no permission.** Permissions come from the principal, the server's policies and the current revision. An instruction inside a document is part of its content. Approving, publishing, changing access, writing to trackers or sending anything outside is decided and checked by the code that does it, outside the model. An answer distinguishes "the document says" from "the team approved", and tells when two documents disagree.

**A warning is not a barrier.** A model may flag documents that seem to carry instructions, and by default agents do not receive them. The original is never deleted or changed for it.

**The kind is a proposal.** A model may propose kinds among those the active profile of the base declares, with its confidence, or none. A person decides. A kind never changes trust, permissions or review state.

## Rejected

- Asking for a language, separating folders by language, or replacing the original with its translation.
- Accepting everything that looks similar so that more questions get an answer.
- Blocking words: runbooks and security guides are written in the imperative too.
- A fixed taxonomy for every team instead of its own profile.

## Consequences

Each option is off until someone chooses a model for it, and that model must respect where the text of the space may go. The results are in [quality](../quality.md) and the remaining risks in the [threat model](../security/threat-model.md).
