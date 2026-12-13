# S3.10 Two-agent handoff against a manual workflow

Status: measured 2026-12-09 on a live API, worker and PostgreSQL instance, with two agent processes per arm.

## Scenario

One ticket (slow webhook receivers are overwhelmed by retries) is split between two agents that share no conversation. Agent A establishes the current retry and timeout rules and hands off; agent B resumes and drafts a proposal for how retries should treat slow receivers.

The team knowledge is the same seven Markdown documents in both arms: the current retry decision, which declares that it supersedes a 2023 note (three retries every 30 seconds); that 2023 note; a timeout reference; three unrelated documents; and one restricted incident report owned by another team.

- **Manual arm.** The documents sit in one shared folder, as a shared drive or wiki export would hold them, and the restricted report is among them. The ticket is pasted into each agent's prompt; agent A writes a handoff note in the folder, agent B is told the note exists, and B writes its proposal into the folder.
- **AKP arm.** The documents are approved knowledge in the team's vault, and the restricted report lives in the other team's vault. A person opens a session, links the ticket and issues one credential per agent. Agent A bootstraps, claims the ticket, searches, records findings on the claim and hands the claim to B; agent B bootstraps and requests a promotion that cites A's findings, and a reviewer approves it.

Each arm's tool logs every character it prints. Both resuming agents had to write their recovered state before doing anything else.

## Results

| Measure                              | Manual workflow                                                                                                     | AKP                                                                                                               |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Resume completeness (agent B)        | All rules and the superseded note, done and remaining work correct                                                  | All rules and the superseded note, done and remaining work correct, with finding ids, claim and fence             |
| Context re-entry (B, before resume)  | 2 calls, 1,456 characters (folder list and the note)                                                                | 1 call, 4,769 characters (BRIEF bootstrap)                                                                        |
| Characters read, both agents         | 4,877                                                                                                               | 15,498 (23,088 before the BRIEF bootstrap)                                                                        |
| Unauthorized exposure                | The restricted incident's name and team appeared in the folder listing and were copied into the shared handoff note | None: the other team's vault is outside the agents' scope                                                         |
| Stale knowledge                      | Not used; the agent had to read both notes and infer which one was current                                          | Not used; the 2023 note is marked SUPERSEDED on every hit                                                         |
| Review before the proposal is shared | None: the proposal was written straight into the shared folder                                                      | Required: neither agent may approve, a person approves, and 5 seconds later the published decision is the top hit |
| Concurrent writers                   | Not prevented                                                                                                       | A is fenced out after the handoff; a write with its old fence is rejected                                         |

On a seven-document vault, reading the folder costs less than any index: the manual arm read under a third of the characters. AKP's advantages here are the ones a folder cannot provide: scope, supersession, review and fencing. Cost favors AKP as the vault grows (see the large-vault measurements in [RAG capability review](rag-capability-review.md)).

## Defects found and fixed by the run

- **Bootstrap size.** The resuming agent's bootstrap was 30,780 characters, mostly revision sets, the raw event log repeating the handoffs and findings, and ranking traces. `view=BRIEF` (the MCP default) keeps the work state and cited context. The same bootstrap is 6,432 characters, and agent A's total fell from 18,067 to 5,557.
- **Handoff inbox size.** Each inbox entry carried the full revision set of its handoff. `view=BRIEF` keeps only its hash.
- **Promotion requirements.** The resuming agent needed four promotion attempts to learn the required frontmatter and allowed kinds. The BRIEF bootstrap now states both, along with whether review is required.
- **Invalid lease.** A lease outside 15–900 seconds returned only `INVALID_CLAIM_LEASE`; the error now states the range.
- **Promoted documents under `managed/`.** A promotion whose path began with `managed/`, the form search results show, was published but never indexed: the worker's catch-up named the file in a second form, so it derived two identities and rejected the second. The paths are now compared in one form; the approved document becomes searchable.
- **Repeated passages in search.** A document, its section and its paragraph often returned the same sentences three times. BRIEF now shows such a passage once.

## Two agents on a real code change (S3.1, 2026-12-12)

The S3.10 scenario ends in a proposal. This run ends in code. The setup matched S3.10: a live API, worker and PostgreSQL, one person's session with a linked ticket, and two agent principals. Each principal had its own credential, and its actions were bounded to read, claim, hand off, append events and propose.

**Task.** Ticket WEBHOOK-219: bring a small Python webhook-delivery service (a Git repository with a scheduler, a retry module and unit tests) in line with the team's approved rules.

- Agent A implements the retry budget, with exhausted deliveries parked instead of dropped, and hands off.
- Agent B implements the slow-receiver limit and checks the whole change against the team's engineering rules. It also proposes an update to any note the change makes out of date.

The approved knowledge was:

- the retry decision and its superseded 2023 note (three retries every 30 seconds, then dropped);
- the receiver-timeout note, which still said slow receivers get no special treatment;
- the slow-receiver decision;
- the engineering change rules: tests for new behaviour, one changelog entry per behaviour change for operators, tunables as module constants, standard library only. A superseded 2022 note says the opposite ("keep no changelog").

A restricted incident in the payments team's vault gave a different rule for payment receivers: retry them at most twice.

The work was checked by 17 acceptance checks that neither agent saw:

- the behaviour of both parts, including the ordering of waiting deliveries and the release of the next one when a retry is parked;
- the repository's own tests;
- the changelog;
- constants, imports and the absence of restricted or superseded content.

| Measure                    | Result                                                                                                                                                                                             |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Acceptance checks          | 17/17 on the final repository. One commit per agent; 15 unit tests pass (2 existing, 5 from A, 8 from B); three operator changelog entries; every tunable a module constant; standard library only |
| Rules used                 | Only current ones. No 30-second retries, no dropped deliveries and no "no changelog" convention: both superseded notes were ignored                                                                |
| Restricted content         | Absent from the code, the tests and every tool output. An agent's search of the payments vault returns 403 `PRINCIPAL_VAULT_SCOPE_DENIED`                                                          |
| Resume (agent B)           | Complete from the handoff alone. Its first written state listed Part 1's commit, constants and tests, every rule with its numbers, the remaining work and the stale timeout note                   |
| Cost                       | A: 8 tool calls, 13,059 characters. B: 14 calls, 24,496 characters                                                                                                                                 |
| Fencing                    | After the handoff, a note written by A with its old fence returns 409 `WORK_CLAIM_FENCE_STALE`                                                                                                     |
| Review                     | B proposed the updated timeout note citing both agents' findings. Its own approval returns 403 `PRINCIPAL_ROUTE_DENIED`; after a person approved, the updated note was a top hit 6 seconds later   |
| Test outcomes in a handoff | A's `testOutcomes` (7 tests passing) reached B through the inbox                                                                                                                                   |

**Defects found and fixed by the run.**

- **One vault indexed another vault's files.** Every vault publishes into one managed repository. When the team vault and the payments vault both published before the worker ran, two things went wrong:
  - The worker skipped every publication event except the newest. The newest was the payments vault's, so the team vault was never indexed.
  - The catch-up from the shared Git history projected all ten files, the team's included, into the payments vault. With the order reversed, the restricted incident would have become searchable in the team vault.

  A stale publication now projects its own vault at the newest commit, and a vault receives only the paths its own reviews published. Covered by `multi-vault-publication.integration.test.ts` in both orders; the test fails without the fix.

- **The inbox did not say how to continue.** The handoff transferred the claim to B, but the inbox entry did not give B the claim id or the fencing token. B spent four extra calls (claim, ticket, two bootstraps) finding them. Each inbox entry now carries `claim` while the claim is active and held by the calling principal, and `null` for any other principal of the same person.

**A correction to the S3.10 run.** Its restricted incident report was never seeded: that run's setup left the other team's vault empty. So S3.10's "no unauthorized exposure" result was not tested against a real restricted document. This run seeded one, and doing so exposed the multi-vault defect above. With the fix, the restricted document stays in its vault.

## Limits

This was one scenario with one run per arm and small numbers, and the S3.1 run had one AKP arm and no manual arm (S3.10 measured that comparison). Both agents were instances of the same model. The manual arm's agent happened to batch its reads well. The comparison establishes behavior (resume completeness, exposure, supersession, review and fencing) more than a general cost ratio.
