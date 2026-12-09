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

## Limits

This was one scenario with one run per arm and small numbers. The manual arm's agent happened to batch its reads well. The comparison establishes behavior (resume completeness, exposure, supersession, review and fencing) more than a general cost ratio.
