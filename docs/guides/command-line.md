# Command line

## What this feature is

`akp` lets a person, or an agent working for them, use a knowledge base without the console: ask, add sources, propose, take part in sessions and decisions and, for people, run the team. It is a client of the API. Every rule about scope, review and team policy is applied by the server.

## When to use it

Use it for work from a terminal, for scripts, and for agents that can run commands. An application that speaks MCP can use the [MCP server](agent-integration.md) instead; both follow the same rules. Reviewing long proposals is easier in the console.

## Configuration

It needs Node 20 or later. Each AKP serves the command line of its own version, so a team needs one address, that of the console:

```bash
npm install -g https://akp.example.com/cli/akp.tgz
akp auth login --server https://akp.example.com
```

`akp auth login` shows a code and opens the page where it is approved. What it stores is a connection of an **agent** of that person: it reads, proposes, adds sources and works in sessions, and it cannot approve. With `--as-me` it stores a token of the person, for them to use; the team policy `PERSON_TOKEN_GOVERNANCE` still decides whether governance actions may be done with a token. `akp auth logout` disconnects it here and in the server.

The files are in `%APPDATA%\akp` or `~/.config/akp` (`AKP_CONFIG_DIR` changes it), readable only by their owner. A connection is only ever sent to the server it was made with. `AKP_API_URL` and `AKP_API_TOKEN`, when set, are used instead.

When the API is called directly and not through the console, set `AKP_CONSOLE_URL` on the API to the address of the console, so that the sign-in link opens the right page.

The console has these steps ready to copy, with its own address, in **Mis agentes → Conectar un asistente**. For a terminal it is one line that installs the command and signs in: `irm https://akp.example.com/install.ps1 | iex` on Windows and `curl -fsSL https://akp.example.com/install.sh | sh` elsewhere. Neither installs Node.

`pnpm --filter @akp/cli build` leaves in `apps/cli/dist/package` a package that can also be published to a registry. Nothing publishes it. A public package lets anybody download it, and LICENSE grants no right to use it: decide that first.

## Normal workflow

| Group                                               | For                                                                                    |
| --------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `recommend`, `init`                                 | Whether a project needs AKP, and prepare a folder when it does not; without signing in |
| `auth`, `config`                                    | Accounts, and settings such as the usual base; several can be kept                     |
| `ask`, `search`, `context`, `doc`                   | Read approved knowledge, always with its source                                        |
| `project`, `code`                                   | Map a repository, and ask it who uses what before a change                             |
| `source`, `proposal`, `review`, `check`             | Add files or folders, propose, decide and check quality                                |
| `session`, `decision`                               | Notes, claims, handoffs and decisions with the rest of the team                        |
| `org`, `space`, `base`, `person`, `policy`, `audit` | Run a team (people only)                                                               |
| `api`                                               | Any other route: `akp api POST /v1/search --field query=retries`                       |

There are more groups: `agent`, `model`, `connector`, `ticket`, `graph`, `fact`, `conflict`, `error`, `context-packet`, `peer` and `schema`. Every operation of the API has a command, made from its contract when it has none of its own.

`akp <group> --help` explains each one. `akp completion bash|zsh|powershell` prints the script that completes commands with Tab.

For agents and scripts:

- `akp commands --format json` lists every command with its arguments, options, examples and exit codes. An agent should read it once.
- When nobody is looking at a terminal, answers are JSON on standard output and failures are JSON on standard error, with `code`, `message`, `hint` and `exitCode`.
- `--format table|json|yaml|csv|value`, `--fields`, `--filter`, `--sort-by` and `--limit` shape any list. In PowerShell, quote lists with commas: `--fields "id,title"`.
- `--dry-run` shows the request a change would send, without sending it.
- `--base` says which knowledge base; `akp config set base <base>` sets the usual one.

## Security and governance boundaries

- An agent's connection does not see reviews, people, policies or audit records, and cannot approve.
- The console passes `/v1` on to the API only for requests with their own token; it never uses the session of a browser there.
- What others wrote is printed without control characters, and cells of a CSV that a sheet would run are neutralised.
- `akp person remove` says what it would do and needs `--yes`.

## Degraded and offline behavior

Only `akp recommend` and `akp init` work offline: there is no local copy of the knowledge. Reads, and writes that carry an idempotency key, are tried up to three times when the server is busy or does not answer.

## Failure and recovery

| Exit code | Meaning                                   |
| --------- | ----------------------------------------- |
| 0         | Done                                      |
| 1         | Failed                                    |
| 2         | Written wrongly, or refused as invalid    |
| 3         | Not signed in                             |
| 4         | Not allowed                               |
| 5         | Not found, or no answer that can be cited |
| 6         | Conflict with the current state           |
| 7         | The server does not answer                |
| 8         | Time ran out while waiting                |

When `akp source add --wait` ends with 8, the files go on being processed: see `akp source jobs`. After a revoked or expired connection, run `akp auth login` again.

## Example

```bash
akp source add ./unit-1 ./unit-2 --base course --dry-run
akp source add ./unit-1 ./unit-2 --base course --wait
```

Folders are read with their subfolders; hidden files, links and types AKP does not read are left out and counted. A file whose content the base already has is not added again, unless `--again` says so. Each file ends as a proposal for a person to review. ZIP files have to be unpacked first.

## Limitations

- Uploads are at most what the server sets with `AKP_UPLOAD_MAX_BYTES` (50 MB by default).
- Work on the server itself (migrations, vault import, doctor) is done with `akp-operator`.
