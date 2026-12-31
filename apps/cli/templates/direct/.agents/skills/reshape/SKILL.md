---
name: reshape
description: Reorganizes a project that was kept another way, or whose aim changed, without losing anything. Use it when there are many copies and versions, when nobody finds the valid file, or when the project takes another direction.
---

# Reorganize the project

Nothing is moved until the person has accepted the plan, or has said beforehand that it can be done. Nothing is deleted at all.

1. **A way back.** With Git, everything committed. Without it, offer to start it, or ask for a copy outside the folder.
2. **What there is.** List folders by what they are for, not file by file: originals, valid deliverables, earlier versions, scripts, scratch, other people's code. Keep the path and the checksum (SHA-256) of every file in `archive/reshape-<date>-before.csv`.
3. **What is valid.** For each deliverable find the valid version by its content, by its date and by what the last notes say; a name such as `final` proves nothing. If it is not clear, ask.
4. **What it is for now.** Read the aim in the documents, or ask for it if it changed. It goes to `AGENTS.md` in two sentences, with the rules that are still followed.
5. **The plan.** Write `archive/reshape-<date>.md` with a table: from, to, why. Show it and wait.
   - Earlier versions go to `archive/`, never to `work/`, which can be emptied and is not in Git.
   - Originals go to `knowledge/sources/` with the name they came with. Only what is made here is renamed.
   - What was already decided, in minutes or old notes, becomes a decision, written as `/propose` says, with the date it was taken, `status: accepted` and a link to where it says so. If that does not say who decided, or what it costs, write that it does not say. What was only proposed stays `proposed`.
   - An original that a later decision made out of date is not corrected: the decision says which part no longer holds.
   - When two documents disagree and nothing settles it, keep both and put the question in `STATE.md`, under "To ask the person".
   - Say what you leave where it is: code that others build, and folders a tool or a script expects.
6. **Do it in parts** once accepted: move, correct the links and the paths in scripts, check that it opens and runs, and go on. If the person accepted beforehand, do not decide for them: a file whose place is in doubt stays where it is, and a doubt about what it says does not stop it from being moved. Ask both in `STATE.md`.
7. **Prove it.** Every checksum of the first list has to be somewhere in the project. List the files that are missing, and those changed on purpose with the reason: `AGENTS.md`, `STATE.md` and the log always are. Add it to the plan. A count of files is not enough.
8. Write `STATE.md`, with the date of the last thing that is known if it is old, and an entry in the log.
