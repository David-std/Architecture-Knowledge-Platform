# ADR 0012 — The history of a project

- **Status:** Proposed.
- **Date:** 2026-12-30.

## Context

What a team decides with its assistants stays in the chat of whoever was there. Commits say what changed, and architecture decisions are few and written late. What was tried, what it gave, what was left aside and why has to be guessed again by the next person, or by the same assistant the next day.

AKP kept work sessions, whose events coordinate several agents on one task, and approved knowledge, which needs a review. Nothing kept what was done and thought, at once and for everybody.

## Decision

1. **An entry for each piece of work**, in the base of the project: what was asked, what was done and why, the results, each decision with who took it and what was left aside, what is still to do, and the commits and files. It can be corrected, and what it said before is kept.
2. **The assistant that did the work writes it.** It is the only one that knows why. A model of AKP reading the chat afterwards would have to guess, and would cost the same tokens again. The instructions of the MCP server tell it to, and `/log` asks for it.
3. **AKP adds what was looked up.** The server already notes what each agent searches for and what it found. An entry carries what its writer asked since the one before. It costs no tokens, and the writer can neither forget it nor make it up.
4. **It is used at once and never as approved.** A search brings the entries that speak of the same, apart from its results and marked as not approved. They are found by their words only: they are not indexed with the documents, and confirm nothing. A base that sets a trust floor for agents keeps from them what others wrote here. Since assistants read it, whoever only reads a base does not write in the history of its team: they keep notes that only they see (2026-12-31).
5. **From an entry to a rule there is a review.** A decision is compared with the approved documents that speak of the same. AKP looks for them, not the writer, and refuses the proposal until each has a verdict and a reason. Two rules that say the opposite are never in force together: what is proposed replaces the old one, which stops being in force once it is approved, or brings its text corrected in the same review, or is not proposed. Decisions that need each other go in one proposal. A policy needs its decision approved first. Who approves is what the team policies say: a person, or an agent where the team allows it. A proposal that comes back brings what was asked: its entry is corrected and proposed again, and the new one takes the place of the first. A decision that waits for its review or passed it keeps its text in the entry, so that nothing is taken for approved that nobody read.
6. **One history, read by all.** Getting up to date (`/sync`) brings the short list of the rules in force each time, because a new conversation knows none of them whatever its person read; and once for each person, whichever of their assistants asks, what was approved, what others did and what stopped holding since the last time. What does not fit is said and comes the next time. Nothing is copied to a history of one's own: two copies would say different things.
7. **The whole conversation is apart**, because it says much more than one may want to share. Only its person sees it until they share it. The command line reads the file its client keeps, on the computer where it is, and sends what was said: not what the tools gave back, nor the lines with a credential. No connector takes part. No client is named in the code: a conversation is found by the folder it worked in, and known by the code its client gives it, or without one by going on with what there was, so that another one never takes its place. Whoever administers the base can take out an entry or a conversation that the team sees, which its writer may have shared by mistake; one that is private they do not even see. Any of them can also go straight to a page to share, without being kept.

## How it was tried

Before this was written down, an assistant worked a day for one person on a small shop, wrote its entry and took its decisions to review; a person approved them; and another assistant, for a second person who had the old rule in their code, got up to date and did its work as the team had decided, and said that the measures did not support the decision. Neither was told how to use AKP. What they reported changed this design: a replaced rule stayed in force, a title cut in the middle of a figure said another thing, and the news hid what had just been approved. A model of seven thousand million parameters on a laptop did the same with six tools, got up to date, answered right and wrote its entry; the whole list of tools is too long for it.

## Consequences

- A history nobody writes is empty. It depends on assistants following instructions, and on the person asking for it when they do not.
- What an entry says may be wrong. It says so everywhere it is shown.
- Whoever only reads a folder of a base does not read its history, which speaks of all of it.
- A client that keeps its conversations in a form of its own has to be given as an exported file.
