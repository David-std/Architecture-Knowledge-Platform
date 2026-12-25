<p align="center"><img src="apps/web/app/icon.svg" width="84" alt=""></p>

<h1 align="center">Architecture Knowledge Platform</h1>

<p align="center">The knowledge of a software team, reviewed by people and ready for their agents.</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#connect-an-assistant">Connect an assistant</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="ARCHITECTURE.md">Architecture</a> ·
  <a href="docs/status.md">Status</a>
</p>

---

AKP is a workspace a team shares with its coding agents. It reads the documents you already have, proposes what is worth keeping, and publishes only what a person approves, as Markdown in a Git repository you own. People and agents then search it, get answers that quote the exact passage, and pass work to each other without losing the thread.

It runs on your own computer or on one server for the team. No outside model is required.

![Search: the documents of a base](docs/assets/search.webp)

![Relations: every document and every part of the code of a repository](docs/assets/relations.webp)

![Code: the map of a repository](docs/assets/code.webp)

## What you can do

|                             |                                                                                                                                                             |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Bring what you have**     | PDF, Word, PowerPoint, Excel, HTML, Markdown, images and scans, one by one or by folder. The original is kept untouched and shown beside what was read.     |
| **Find and ask**            | Search in one language over documents in another. Answers cite the passage they come from, and say so when there is not enough to answer.                   |
| **Decide what is true**     | Every change is a proposal with its evidence and its differences. Whoever your policy names approves it; Git keeps the history and the way back.            |
| **Work with agents**        | Sessions, claims so that two agents do not do the same work, handoffs, and architecture decisions with their alternatives and objections.                   |
| **Understand the code**     | A map of each repository: its modules, who uses what, what a change reaches and which tests cover it. It is made on your computer and the code is not sent. |
| **See how it all connects** | Relations between documents, concepts and code, drawn and as a list.                                                                                        |
| **Keep your tools**         | Issues and pull requests from Jira, Linear and GitHub. They stay the authority; writing to them is off until you allow it.                                  |
| **Stay in control**         | Organizations, spaces and bases with roles, team policies for people and agents, invitations, audit and quality checks.                                     |

Everything is in the web console (Spanish and English), on the command line and in MCP, with the same rules.

## How it works

![People, assistants and terminals reach one API; behind it are knowledge, team work and governance; approved knowledge is kept in Git](docs/assets/architecture.svg)

Approved Markdown in Git is the source of truth. Search indexes, relations and code maps are made from it and can be rebuilt. A model may read, propose or write an answer; it approves nothing unless the team decides to allow it, and a good search score never turns a text into a fact.

![A document is added, read, proposed, reviewed, published and used](docs/assets/knowledge-cycle.svg)

## Quick start

You need Node.js 24, pnpm 10.34.5 and Docker with Compose.

**1. Configure.** Copy the example and replace `AKP_API_TOKEN` with a random secret of at least 24 characters.

```powershell
Copy-Item .env.example .env
```

**2. Start the services and prepare the database.**

```powershell
docker compose up -d --build --wait postgres minio extractor
pnpm install --frozen-lockfile --strict-peer-dependencies
pnpm akp-operator db migrate
pnpm akp-operator token provision
pnpm akp-operator user set-password --email admin@localhost
```

**3. Start AKP**, each line in its own terminal.

```powershell
pnpm --filter @akp/api dev
pnpm --filter @akp/worker dev
pnpm --filter @akp/web dev
```

Open <http://127.0.0.1:3000>, sign in as `admin@localhost` and follow the first steps: create a base, add your documents and approve the first proposals.

Do you already keep notes in Markdown? `akp-operator vault import` brings a whole folder, read-only: see [local operations](docs/runbooks/local-operations.md).

## Connect an assistant

In the console, **Mis agentes → Conectar un asistente** gives the address or the command of each one, ready to copy. The person approves the connection in the browser and chooses the bases and what it may do. No token is copied by hand.

| Your assistant             | What to give it                                                         |
| -------------------------- | ----------------------------------------------------------------------- |
| Accepts remote MCP servers | `https://<your-akp>/mcp`                                                |
| Only starts programs       | `npx -y https://<your-akp>/cli/akp.tgz mcp --server https://<your-akp>` |

An assistant can also do the model work of a space with the plan its person already has, so the server needs no key. Tell it: _"Do the pending AKP work"_.

From a terminal:

```bash
akp auth login --server https://<your-akp>
akp ask "How many times is a delivery retried?"
akp source add ./docs
akp project push
```

More in [agent integration](docs/guides/agent-integration.md) and the [command line](docs/guides/command-line.md).

## Put it on a server for the team

One node holds the shared state and everyone connects to it. `docker-compose.team-node.yml` runs the API, the worker, the console and MCP; `ops/public/setup.sh` adds HTTPS, generated passwords and daily backups for a server on the internet. Start with [enterprise deployment](docs/guides/enterprise-deployment.md).

## Documentation

| I want to…                            | Read                                                                                                                 |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Learn the console                     | [Recorrido de la consola](docs/guides/web-walkthrough-es.md) (Spanish)                                               |
| Run and maintain it                   | [Local operations](docs/runbooks/local-operations.md), [operations and recovery](docs/guides/operations-recovery.md) |
| Know what is on, optional and limited | [Product status](docs/status.md)                                                                                     |
| Understand the design                 | [Architecture](ARCHITECTURE.md), [decisions](docs/adr/), [threat model](docs/security/threat-model.md)               |
| Work on the code                      | [Contributing](CONTRIBUTING.md), and [AGENTS.md](AGENTS.md) if you are an agent                                      |
| See everything                        | [Documentation index](docs/README.md), [changelog](CHANGELOG.md)                                                     |

## Status and license

AKP is pre-1.0. By default it listens only on this computer, and exposing it needs the controls described in [enterprise deployment](docs/guides/enterprise-deployment.md).

It is proprietary software: all rights reserved, no license is granted without written permission ([LICENSE](LICENSE)). Third-party components keep their own licenses ([notices](THIRD_PARTY_NOTICES.md)).
