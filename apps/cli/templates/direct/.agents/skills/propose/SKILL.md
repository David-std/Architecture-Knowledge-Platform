---
name: propose
description: Writes a decision, or each decision of a plan, for a person to accept. Use it when something others rely on is chosen, when a plan is ready, or when someone asks to record a decision.
---

# Propose a decision

1. Take out of the conversation what was decided. One file for each decision that can be accepted alone; small steps are not decisions.
2. Look in `knowledge/decisions/` for those that speak of the same. If one says the opposite, the new one replaces it: say which.
3. Write `knowledge/decisions/<date>-<title>.md`:

   ```markdown
   ---
   id: 2026-01-15-one-database
   type: decision
   status: proposed
   ---

   # One database for everything

   **Why now:** what forces the choice.
   **Decision:** what is done, in one or two sentences.
   **Left aside:** each alternative, and why.
   **It costs:** what gets worse or harder.
   **Look again if:** what would change it.
   ```

4. Show them and ask. Change `status` to `accepted` only when a person says yes, with who and the date. A replaced one stays, with `status: replaced` and a link to the new one.
