# Choose a method

Not every project needs AKP. An agent works well when it has the right context: it reads what it needs, plans and works. Use the simplest method that is enough, and move up when you see the signs, not just in case.

| Method                  | What it is                                                                         | For                                                                                      | How the team works      |
| ----------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------- |
| **1. Direct**           | Rules for the assistant, the state of the work, decisions and a log, in folders    | A personal or small project: the assistant reads what each task needs                    | Alone, or in Git        |
| **2. Organized folder** | The same and a wiki: short pages that cite the sources, with an index              | A medium one: the same sources are used many times and have to be related to each other  | Git, with pull requests |
| **3. Platform**         | AKP: search, relations, code maps, permissions, reviewed knowledge and shared work | A product of months, with several people or repositories, and knowledge someone approves | AKP, beside Git         |

The first two hold **what is written outside the code**: documents, rules, decisions, research, a thesis.

They are also **a memory that no conversation has by itself**. One conversation has a limit: when it fills up, what was said first is summarized or lost, and when it ends, all of it is. What is written stays, adds up the rules and decisions of every conversation and every person, and the next one goes on from there without being told again. The platform holds that too, with a search that gives the assistant only what it needs, maps of the code, and what a team asks for: permissions, reviews and shared work.

Each one has what the one before has, so moving up adds and does not move anything.

What they cost, about, in tokens of a large model, from [the trials below](#what-is-known-and-what-is-not):

| Method               | To put in order what there is already                | To keep it                                     | Each answer      |
| -------------------- | ---------------------------------------------------- | ---------------------------------------------- | ---------------- |
| A loose folder       | Nothing                                              | Nothing, and nothing is remembered             | 16,000           |
| **Direct**           | 7 times what the documents take                      | 90,000 to 180,000 each time many arrive        | 16,000           |
| **Organized folder** | 10 times what the documents take                     | 140,000 to 260,000 each time many arrive       | 13,000 to 22,000 |
| **Platform**         | Nothing for the search: its models run on the server | Nothing; a server to run, and people to review | 20,000           |

A project that starts with the direct method does not pay the first column: it writes the state, the decisions and the log as it goes.

## Which one is yours

Take the first answer that fits.

1. **Do people of the same project have to see different things, or must every approval be kept with its evidence?** Platform, even if the project is small. If a separate repository or a pull request solves it, go on.
2. **Do several people and agents work on the same knowledge at once, for months or across several repositories?** Platform.
3. **Is there a program that does not fit in one reading, and also documents that the tasks go back to?** Platform: it saves reading both again and again. The code alone is not a reason, and the documents alone are not either.
4. **Do the tasks cross many documents, or go back to the same ones again and again?** Organized folder.
5. **None of these?** Direct. If everything written is a few short pages, not even that yet.

You do not need the platform when one person or a small team keeps one repository, everyone may see everything and a pull request is enough to agree.

The command line asks the same, after looking at the folder:

```bash
akp recommend ../shop
akp recommend ../shop --repeated --no-shared --format json
```

It needs no server and no account, writes nothing and sends nothing. It counts the documents, the code and their size, the PDF and Office files, the words of `AGENTS.md` and, with Git, how many addresses changed the documents in 90 days. In a terminal it asks only what can still change the answer; elsewhere it says which answers would change it. The rules are fixed: the same folder and answers always get the same method. Size and number of people never move it up by themselves. Size counts for who goes back to the documents: with more code beside them than fits in one reading, it recommends the platform, and over 600 different ones it says that a search costs less than having them organized. Copies such as `report_v2` count once, and it says how many there are.

If you hesitate between two, take the simpler one. Moving up later keeps what you wrote.

## Direct

```bash
akp init --method direct ../thesis
```

It creates what is missing and never changes a file that is there; `--dry-run` only says what it would do.

```text
AGENTS.md                what the project is, and its own rules
STATE.md                 where the work is now, in a page
knowledge/
  METHOD.md              how the project is kept: a place for each thing
  sources/               originals, never changed
  decisions/             one file each: what was decided, left aside and why
  log.md                 what was done and when
outputs/                 what is delivered, one valid version of each
conversations/           whole conversations someone chose to share
archive/                 earlier versions that Git does not have, never emptied
work/                    drafts, out of Git
.agents/skills/          the commands
```

The point is that a new conversation goes on where the last one stopped: it reads `STATE.md` when it starts and rewrites it when it ends. Decisions, log and shared conversations are also how a team passes on what it knows, through Git.

| Command    | For                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------ |
| `/sync`    | Start: where the work is and what changed                                                  |
| `/log`     | Finish: leave the state, the log and the decisions written                                 |
| `/propose` | Write a decision, or each one of a plan, for a person to accept                            |
| `/check`   | Look for disorder, contradictions and what is out of date                                  |
| `/share`   | Keep a conversation as a page                                                              |
| `/reshape` | Put in order a project kept another way, or whose aim changed. It proposes before it moves |

They are [skills](https://agentskills.io/specification), an open format that many assistants read in `.agents/skills`. For one that looks elsewhere, `--skills-in .name` puts them there too and `--rules-in NAME.md` makes its rules point to `AGENTS.md`.

Keep `AGENTS.md` short, with what is unusual in the project. [A study of 438 tasks](https://arxiv.org/abs/2602.11988) found that these files do not make an agent solve more in general and cost about 20% more, and that describing the repository in them does not help.

## Organized folder

```bash
akp init --method folder
```

It adds `knowledge/wiki/`, `knowledge/index.md`, their rules in `knowledge/WIKI.md`, and two commands: `/add` brings a source into the pages and `/ask` answers from them.

It follows the [LLM Wiki](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f) of Andrej Karpathy: sources that are not touched, a wiki the model writes from them, and a file with its rules. The assistant adds sources, answers from the pages and checks from time to time that they still agree. He leaves folders and formats open; these are ours.

It has two weak points. A mistake in a page is repeated in the answers, so each statement carries its source and a person reads what the assistant writes. And each source added reads the index again, so the more there are the more each one costs: add those that are used, not all there are.

## Without the command line

An assistant can do the same with this page and [the templates](../apps/cli/templates). Give it the address of the page and ask it to prepare your project. If you are that assistant:

1. Look at the project and say what you see: how many documents, copies kept as versions, rules, a history in Git. Change nothing.
2. Ask the questions of [which one is yours](#which-one-is-yours), one at a time, and stop at the first yes. Recommend the simplest method that fits, and say what would change it. If the answer is the platform, do not prepare a folder.
3. When the person accepts, copy the templates: `direct`, and `folder` over it for an organized folder. Add `work/.gitignore` with two lines, `*` and `!.gitignore`. Never overwrite a file: if there is an `AGENTS.md`, propose the lines to add.
4. If there was work already, follow the `reshape` skill you have just copied.

## Signs to move up

**From direct to an organized folder**

- The agent reads the same documents again in every session.
- You explain the same thing twice, or a conclusion is lost.

**From an organized folder to the platform**

- The agent opens many pages to answer one thing, or does not find something that is written.
- Contradictions stay unresolved, or changes of several people collide.
- Someone needs permissions, validators or a service around the folder.

A long index or a large folder is not a sign: give the assistant a search over its files first. One sign, once, is not enough either: tidy the folder. If it comes back, move up.

## Move a folder to AKP

You need [AKP running](../README.md#quick-start). There are two ways in, and the folder is not changed by either.

|                      | Import the folder                                                                                       | Add its files                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| **Command**          | `akp-operator vault import`                                                                             | `akp source add`                                                    |
| **Where it runs**    | On the computer that has the AKP database                                                               | On any computer connected to AKP                                    |
| **What it reads**    | Only Markdown                                                                                           | Markdown, PDF, Office, HTML, images and the rest of what AKP reads  |
| **What comes of it** | Every page can be searched at once, and none counts as reviewed by a person, whatever it says of itself | Each file is a proposal that a person reviews                       |
| **Good for**         | Trying AKP with the folder as it is                                                                     | Bringing the originals, and what will be kept as approved knowledge |

To try it:

```powershell
pnpm akp space list
pnpm akp-operator vault import --vault-path <folder>/knowledge --space-id <space-id> --read-only
```

- `space list` gives the id of the space. It is a command for people: sign in with `akp auth login --as-me`.
- `[[page]]` links and the `sources` of each page become relations. Ordinary Markdown links do not.
- A page without `id` comes in too, and the report says so. A `[[…]]` link to something that is not Markdown, such as a PDF, is reported as unresolved.
- While you keep writing in the folder, import it again to bring the changes. The base is made equal to the folder: what is no longer in it is marked as removed, **and so is what was approved in AKP in that same base**. Once you approve changes in AKP, stop importing.

Moving is worth it if AKP answers your usual questions better than the folder did. Ask both the same ones before you decide.

## Leave AKP

What is approved is Markdown in a Git repository of yours: `node scripts/managed-repository.mjs` says where. Copy it and go on with it as a folder. `akp base export --its-format OKF_0_2` gives the same with its evidence and relations in one JSON file, up to 5,000 documents. Permissions, sessions, the search and the records of who approved what stay in AKP: [export the audit](architecture/audit-export.md) before you turn it off.

## What is known, and what is not

Others have measured organized folders against searching the originals. The studies are small and do not agree in everything:

| What was compared                                                                                     | Result                                                                                                                                                        |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [150 to 600 documents](https://arxiv.org/abs/2612.35420), one search without vectors                  | No steady advantage in what is answered. About half the tokens in questions that cross documents. Four times the documents cost ten times as much to organize |
| [24 papers, 13 questions](https://arxiv.org/abs/2605.18490)                                           | The folder joined several papers better and took 21 times the tokens to answer. Its citations were not better                                                 |
| [60 pages, 13 questions](https://osisdie.github.io/blog/2026/hybrid-vs-llm-wiki-eval/), by its author | 12 right against 13 with a search, and 13,055 tokens an answer against 1,407. The one wrong had mixed the rules of two clients in one page                    |
| [A folder of 709 pages](https://arxiv.org/abs/2607.04576), reached in several ways                    | Left to choose, the agent did not open the index: it went to the page. A summary in each page and a search made it 30% cheaper, and as good                   |

So an organized folder is worth it for questions that join several documents and are asked often, not for looking up a fact. `akp recommend` works with two sizes, as a guide: under 60,000 tokens of documents it does not advise organizing them, because at that size it did not pay in the trial below; over 200,000, [which a model provider gives](https://www.anthropic.com/engineering/contextual-retrieval) as the most to hand over whole, it says that they do not fit in one reading.

- Karpathy says that the index is enough at a moderate scale, about 100 sources and hundreds of pages. It is his experience, not a limit.
  Here, one small trial with an invented shop of 20 short documents, about 2,000 tokens, some of them out of date on purpose. The same large model worked in all of it:

| What was tried                                                                              | A folder with no method | Direct         |
| ------------------------------------------------------------------------------------------- | ----------------------- | -------------- |
| Going on with the work: what the third conversation knew, of 12 points, three projects each | 11.5, 11.5 and 12       | 10.5, 11, 11.5 |
| Answering 20 questions, four of them without an answer                                      | 20                      | 20             |
| Tokens of the three conversations                                                           | 150,000                 | 171,000        |

So **a project this small needs none of this**: the assistant reads it whole each time and leaves its own notes. The difference in points is too small to mean anything, and the method costs 14% more. `akp recommend` says so. The points were graded without knowing which was which; the questions, by whoever wrote them.

Another trial shows what the first two methods are not for. Nine questions about the code of a real program of some 110,000 tokens:

| What was tried                                        | The program alone | And three documents about it | And a wiki of thirty pages about it |
| ----------------------------------------------------- | ----------------- | ---------------------------- | ----------------------------------- |
| A large model: right answers, of 9                    | 9                 | 9                            | 9                                   |
| A large model: tokens of each answer                  | 23,700            | 25,100                       | 22,100                              |
| A 9B model on a laptop: points, of 54 in three rounds | 7                 | 16                           | 27                                  |
| Tokens to write them, once, by the large model        | none              | 328,000                      | 360,000 to 500,000                  |

So for a capable model **describing code that it can read does not pay**: the wiki saved 7% of each answer, and it would take more than 200 questions to recover what it cost. Write down what the code does not say. A small model is another matter: it got lost in the code, and what a large one had written took it from 7 points to 27, still half of them. The answers were graded by one reader, shuffled for the large model and the first two of the small one, and many told which was which.

For code the saving is in the map of the platform, which tells who uses each part without opening file after file. In one small trial a capable model gave the same answers with about 10% fewer tokens. A small model spent half, and completed 8 tasks of 12.

The last one is on their own ground: 24 loose documents of a real project, 62,000 tokens of audits, research, decisions, reports and a diary, which arrived in three rounds and often corrected what an earlier one said. Direct and the wiki were kept by a new conversation in each round, without knowing what would be asked. Then new conversations answered 12 questions with a large model: what joins several documents, what holds today, why something was decided, and two without an answer.

| What was tried                                 | The loose folder | Direct  | Wiki      | AKP       |
| ---------------------------------------------- | ---------------- | ------- | --------- | --------- |
| A large model: right answers, of 12            | 12               | 12      | not asked | 12        |
| A large model: new tokens for each answer      | 15,700           | 15,500  | not asked | 19,600    |
| A 9B model on a laptop: points, of 24          | 7                | 8       | 11        | not asked |
| Tokens of a large model to prepare and keep it | none             | 435,000 | 635,000   | none      |

The large model was not asked with the wiki: the other three had left nothing to improve. The answers were graded by one reader, shuffled.

- **These answers came from a large model in new conversations, with room to spare.** It is the best case for a loose folder. A conversation that is already full does not have that room, and has to find again what it forgot; that is where a short state and the decisions are worth most. [With notes left for the next conversation](https://aclanthology.org/2026.emnlp-main.738.pdf), others measured 42 to 63% fewer tokens and 1 to 10 points more tasks solved, over 181 handoffs and three models.
- **In that best case a large model needs no method to answer well,** and putting in order what is already written does not come back in tokens.
- **What did matter was that somebody had written the state, the decisions and a diary.** The diary that each conversation had left for the next served for 6 of the 12 questions, and 2 of them had their answer nowhere else. That is what the direct method is for, and it is written once, as the work is done.
- **The wiki helps a small model, and people.** With it, one that runs on a laptop went from 7 points to 11 over documents, and from 7 to 27 of 54 over code. It still missed more than half: what a large model writes guides it, and does not replace one. For people there are pages to read, and a list of what contradicts what.
- **AKP cost a little more for each answer at this size.** It is for what a folder cannot do: more than fits in one reading, code, permissions, reviews and shared work.
- AKP has to prove its value [against a plain folder](adr/0004-core-product-scope-and-simplification.md). What has been measured of its search is in [quality](quality.md).
