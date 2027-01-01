---
name: check
description: Looks for disorder, contradictions and things out of date in the project, and proposes a correction for each. Use it from time to time, before a delivery, or when something does not add up.
---

# Check the project

Look, and change nothing yet:

- `STATE.md` against the files: does the valid version exist, is what it says still so?
- Copies of the same thing (`_v2`, `final`, a date, `(1)`), and files outside their place.
- Accepted decisions that contradict each other, or that the work does not follow.
- Rules in `AGENTS.md` that nobody follows, repeat others or can be guessed. If it is longer than a page, what to take out.
- With `knowledge/WIKI.md`: statements without a source or that a newer source changed, pages that contradict each other, that nothing links to or that the index lacks.

Give a list, the most harmful first, with a correction for each. Do those the person accepts, and note it in the log.

If the command `akp` is there, run `akp recommend`: it says whether this way of working is still enough.
