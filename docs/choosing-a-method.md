# Choose a method

Not every project needs AKP. An agent works well when it has the right context: it reads what it needs, plans and works. Use the simplest method that is enough, and move up when you see the signs, not just in case.

| Method                  | What it is                                                                         | When it is enough                                                                        | How the team works         |
| ----------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------- |
| **1. Direct**           | `AGENTS.md` and a folder with reference documents                                  | The agent can read what each task needs                                                  | GitHub                     |
| **2. Organized folder** | Originals, short pages that cite them, an index and a log, all of it Markdown      | The same sources are used many times and have to be related to each other                | GitHub, with pull requests |
| **3. Platform**         | AKP: search, relations, code maps, permissions, reviewed knowledge and shared work | A product of months, with several people or repositories, and knowledge someone approves | AKP, beside GitHub         |

## Which one is yours

Take the first answer that fits.

1. **Do people of the same project have to see different things, or must every approval be kept with its evidence?** Platform, even if the project is small. If a separate repository or a pull request solves it, go on.
2. **Do several people and agents work on the same knowledge at once, for months or across several repositories?** Platform.
3. **Do the tasks cross many documents, or go back to the same ones again and again?** Organized folder.
4. **None of these?** Direct.

You do not need the platform when one person or a small team keeps one repository, everyone may see everything and a pull request is enough to agree. Having a lot of code is not a reason by itself: an agent already knows how to search in it.

If you hesitate between two, take the simpler one. Moving up later keeps what you wrote.

## Direct

Write in `AGENTS.md` what the project is, how it is run and checked, and which document to read for what. Put those documents in one folder, such as `reference/`. There is nothing else to maintain.

## Organized folder

Copy the [knowledge folder](../examples/knowledge-folder/README.md): it has the rules for the agent, the index and the log, ready to use.

It follows the [LLM Wiki](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f) of Andrej Karpathy: sources that are not touched, a wiki the model writes from them, and a file with its rules. The agent adds sources, answers from the pages and checks from time to time that they still agree. Folders and formats are left open there; the ones in the example are ours.

Its weak point is that a mistake in a page is repeated in the answers. So each statement carries its source, and a person reads what the agent writes.

## Signs to move up

**From direct to an organized folder**

- The agent reads the same documents again in every session.
- You explain the same thing twice, or a conclusion is lost.

**From an organized folder to the platform**

- The agent opens many pages to answer one thing, or does not find something that is written.
- The index is too long to be read at the start of each task.
- Contradictions stay unresolved, or changes of several people collide.
- Someone needs permissions, validators or a service around the folder.

One sign, once, is not enough: tidy the folder first. If it comes back, move up.

## Move a folder to AKP

You need [AKP running](../README.md#quick-start). There are two ways in, and the folder is not changed by either.

|                      | Import the folder                                                                                       | Add its files                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| **Command**          | `akp-operator vault import`                                                                             | `akp source add`                                                    |
| **Where it runs**    | On the computer that has the AKP database                                                               | On any computer connected to AKP                                    |
| **What it reads**    | Only Markdown                                                                                           | Markdown, PDF, Office, HTML, images and the rest of what AKP reads  |
| **What comes of it** | Every page can be searched at once, and none counts as reviewed by a person, whatever it says of itself | Each file is a proposal that a person reviews                       |
| **Good for**         | Trying AKP with the folder as it is                                                                     | Bringing the originals, and what will be kept as approved knowledge |

To try it with the example folder:

```powershell
pnpm akp space list
pnpm akp-operator vault import --vault-path <folder>/knowledge --space-id <space-id> --read-only
```

- `space list` gives the id of the space. It is a command for people: sign in with `akp auth login --as-me`.
- `[[page]]` links and the `sources` of each page become relations. Ordinary Markdown links do not.
- A page without `id` comes in too, and the report says so. A `[[…]]` link to something that is not Markdown, such as a PDF, is reported as unresolved.
- While you keep writing in the folder, import it again to bring the changes. The base is made equal to the folder: what is no longer in it is marked as removed, **and so is what was approved in AKP in that same base**. Once you approve changes in AKP, stop importing.

Moving is worth it if AKP answers your usual questions better than the folder did. Ask both the same ones before you decide.

## What has not been measured

- That a folder spends more tokens as it grows is reasonable, but it is a hypothesis: nobody has compared the three methods here. So this page gives signs and no limits.
- Karpathy says that the index is enough at a moderate scale, about 100 sources and hundreds of pages, and that a search is wanted as the wiki grows. Take it as a moment to look at the signs, not as a limit.
- AKP has to prove its value [against a plain folder](adr/0004-core-product-scope-and-simplification.md). What has been measured of its search is in [quality](quality.md).
