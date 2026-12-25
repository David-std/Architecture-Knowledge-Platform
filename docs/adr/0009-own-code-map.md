# ADR 0009 — Our own map of the code

- **Status:** Accepted by the owner.
- **Date:** 2026-12-23.

## Context

The code graph was made by an external program that the worker ran over a copy of the repository on the server. That tied AKP to the program's version and to Python, needed every repository to be on the server, and joined uses to definitions by name, so two methods with the same name were mixed.

## Decision

1. **Made by AKP.** `packages/code-map` reads the code. It depends on no outside program or service.
2. **Made where the code is.** `akp project push` makes the map on the person's computer, or in their CI. The server has no access to repositories and scans none.
3. **Without the source.** Names, signatures, first sentences of comments and relations are sent; the code is not.
4. **Types instead of names.** Where the types of a language can be read, a use is tied to what it resolves to. In the rest a use is tied only when its name leaves no doubt, and the answer says that some may be missing.
5. **One map, two uses.** Questions about code are answered from the map. The worker also turns it into the `CODE` domain of the federated graph, which joins code with decisions, services and what was observed at run time.

## Consequences

- The external provider, scanning on the server, its settings and its routes are gone. `POST /v1/projects/maps` replaces `POST /v1/projects/scan`, and `GET /v1/projects/{project}/map/*` replaces the `/v1/code/*` questions.
- A map is as fresh as its last push. It always says its commit.
- Supporting a language well is now our work.
- A search about code returns approved documents that name it. The document that a scan used to write by itself, outside of Git and of review, is no longer made.
