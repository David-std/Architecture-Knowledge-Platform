# ADR 0013 — A method for each size of project

- **Status:** Proposed.
- **Date:** 2026-12-30.

## Context

AKP is worth its cost for a product with a team. Many projects are smaller, and what fails in them is something else: each conversation with an assistant starts from nothing, versions pile up by hand and nobody finds why something was decided. Recommending the platform to them would be dishonest, and [ADR 0004](0004-core-product-scope-and-simplification.md) asks AKP to prove its value against a plain folder.

## Decision

1. **Three methods, each one inside the next.** Direct (rules, state of the work, decisions and log), organized folder (the same and a wiki) and platform. Moving up adds files and moves none.
2. **Fixed rules recommend, not a model.** `akp recommend` gives the same answer to the same folder and answers. It starts at the simplest and moves up for what is seen or answered. It has to be able to say that AKP is not needed.
3. **People do not count, what they do does.** Different permissions, approvals with their evidence, or several people changing the same knowledge at once lead to the platform. A number of people does not. Size leads to it only over 600 different documents that the tasks go back to, the most that a published measurement has organized.
4. **`akp init` creates and never changes.** What is there stays. An assistant proposes how to put in order what there was, and moves it when a person accepts.
5. **The commands of the assistant are skills in `.agents/skills`**, an open format, and no assistant is named. Those that exist in AKP too have the same name.
6. **A person accepts each decision in the first two methods.** Approval by an agent needs permissions that a folder cannot enforce.
7. **A search over the folder is an improvement of the second method**, not a fourth one.
8. **No screen in the console.** Whoever opens it has AKP already. The command and a public page, which an assistant can follow alone, come before.

## Left aside

- **Asking a model which method fits.** It would vary from one day to another and could not be checked.
- **One template with everything.** Whoever writes a thesis does not need a wiki with its index.
- **Validators, roles and services in the folder.** That is the platform, made worse.

## Consequences

- The command line works without a server for the first time, in these two commands.
- Nothing enforces the rules of a folder: it depends on assistants following instructions.
- That permissions, approvals and work at once ask for the platform is a judgement. The three methods have to be compared with the same questions before this is announced as a recommendation that was measured.
- The command is served by each AKP. Publishing it apart, for who has none, is another decision, and needs one about the license.
