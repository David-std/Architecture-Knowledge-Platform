# Knowledge folder

A small folder that an agent keeps in order and a person can read: originals, short pages that cite them, an index and a log. It is Markdown in Git, with no server, no roles and no validators.

It is an example to copy, not part of the platform. [Choose a method](../../docs/choosing-a-method.md) says when it is enough, when less is enough and when it falls short.

## Use it

1. Copy `AGENTS.md`, `knowledge/` and `outputs/` into your repository. If you already have an `AGENTS.md`, add these rules to it.
2. If your assistant reads its rules from another file, make that file point to `AGENTS.md`.
3. Put a first document in `knowledge/sources/` and ask: _"Add this source to the knowledge folder"_.
4. Read the pages it wrote and correct them. Say in `AGENTS.md` whatever you had to repeat.
5. Ask your questions. From time to time ask: _"Check the knowledge folder"_.

| Path                 | What it has                                       | Who writes it     |
| -------------------- | ------------------------------------------------- | ----------------- |
| `AGENTS.md`          | The rules the agent follows                       | People            |
| `knowledge/sources/` | Originals, never changed                          | People            |
| `knowledge/wiki/`    | Short pages, each statement with its source       | The agent         |
| `knowledge/index.md` | One line for each page; it is read first          | The agent         |
| `knowledge/log.md`   | What was added or changed, and when               | The agent         |
| `outputs/`           | Reports and deliverables, apart from what is true | People, the agent |

The team is the one your repository already has: changes that matter are reviewed in a pull request.

The method is the [LLM Wiki](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f) of Andrej Karpathy, which leaves folders and formats open. The names and the format of the pages here are ours.
