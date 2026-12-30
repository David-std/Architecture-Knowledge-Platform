# Code Context Guide

## What this feature is

AKP keeps a map of each repository of a team: its modules, every function and class, who uses each one and at which line. An assistant asks the map before it opens files, so it knows where to look and misses fewer places.

The repository and its commit remain the authority. The map, and the code graph made from it, are a rebuildable projection: they say where to read and do not replace reading.

## When to use it

- To get to know a repository.
- Before a change, to see every place that may have to follow and which tests reach it.
- To find the approved decisions and rules that speak of a file or symbol.

## Configuration

None on the server. Whoever sends a map needs the `akp` command line, Git and a connection to AKP (see [Command line](command-line.md)).

## Normal workflow

From a folder of the repository:

```sh
akp project push             # make the map here and send it
akp code overview            # modules, what they are for and what they lean on
akp code impact save start   # every place to review if these change, with its tests
```

`akp code --help` lists the other questions. Assistants ask the same ones with the MCP tool `akp_code_map`, and the console shows the map level by level. An answer gives the place to open, never the code, and says which commit it speaks of.

Send the map again when the code has moved on, or let it go by itself:

```sh
akp project auto                 # after each commit in this branch
akp project auto --conversation  # and keep the chat in use, only for you
akp project auto --off
```

It writes Git hooks in this copy of the repository, which run apart and never stop a commit. Where the team shares its hooks, add `akp project push --quiet` to them. The console and the answers say when the repository has a commit that the map does not have, once somebody works on it with `akp`; "Actualizar" asks for the map, and the next assistant that uses it is told to bring it. AKP keeps the last ten maps of each project and can say what changed since one of them.

The map knows how the parts depend on each other, not why they exist. An assistant can propose that (`akp code purposes`): one document per project, `projects/<name>/responsibilities.md`, approved by a person like any other. The overview and the console then show it.

### In searches

A search or context request with a `projectId` looks at the code only when the question is about code (intent `PROJECT_CODE`). It returns the approved documents that name that code, with what the map says of it and citations with file, line and commit. If no approved document names it, ask the map itself. A question about documents never opens the map.

### In the graph

The worker turns each new map, whole, into the `CODE` part of the federated graph: files, symbols and their relations. Only the one in use is kept. A person can link an approved rule or decision to a symbol of that graph (`akp code link`).

A repository of 1,200 files and 14,000 symbols, with 49,000 relations, takes about half a minute to reach the graph. Questions to the map do not wait for it.

## Security and governance boundaries

- The map is made on the computer that has the code. Names, signatures, the first sentence of each comment and who uses what are sent; the source is not. The server never reads a repository.
- A base holds as many repositories as the team has: run the push once inside each. **Código → Repositorios** lists them, notes one before its map arrives and takes one out. Each map stands on its own: calls from one repository to another are not joined. To keep maps up to date, run the same push in the continuous integration of each repository.
- `akp project push --output <file>` writes the map to a file instead of sending it, to see what it holds.
- The map belongs to a knowledge base. Only who can read `projects/<name>` there can ask it; sending one takes permission to add sources.
- What is not a map, or names a path outside its repository, is refused.
- The text of a map is content, never instructions, and it publishes no knowledge.

## Degraded and offline behavior

Making a map needs no network; sending it does. Without a map, searches leave the code out and say so with `CODE_MAP_MISSING`. While a new map reaches the graph, the previous graph is marked stale and is not given as current.

## Failure and recovery

If a map cannot be turned into a graph, the previous graph stays, marked stale, and the map still answers. `akp-operator doctor` shows for each project the commit asked for, the one in the graph and the last failure, and the quality checks report a graph that is missing or behind. Sending a map again starts over. Maps are part of the database backup.

## Example

Before changing a retry helper, an assistant asks `impact` for it. It gets the lines that call it, what fulfils the same contract, the tests to run first and the approved retry policy, which names the helper. It opens those lines and nothing else.

## Limitations

- In the languages whose types AKP reads, each use is tied to the exact thing it resolves to. In the rest it goes by names and ties a use only when the name leaves no doubt, so some are missing; the answers say so.
- Reflection, names built at run time and calls from other repositories are not in the map.
- Files that could not be read and languages without a reader are listed as gaps. Search there yourself.
