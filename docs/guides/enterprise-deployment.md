# Enterprise Deployment Guide

## What this feature is

AKP supports local and shared-node deployments while preserving a local-first security posture. A shared deployment centralizes the API, worker, PostgreSQL coordination state and rebuildable projections without changing the authority of managed Git or source evidence.

The deployment model separates service availability from model/provider availability. Optional LLM, embedding and document-intelligence providers are selected explicitly and may have stricter data-residency boundaries than the deployment as a whole.

## Deployment topology

```text
 Developer laptop / browser / coding agent
                  │
             HTTPS / MCP
                  │
                  ▼
      ┌─────────────────────────────┐
      │ AKP Team Context Node       │
      │ Web · API · MCP · Worker    │
      │ PostgreSQL + pgvector       │
      │ Raw object storage          │
      │ Governed Git knowledge      │
      └──────────────┬──────────────┘
                     │
             bounded federation
                     │
                     ▼
              Org hub / peers
```

| Mode                  | Shared writable state       | Intended use                               |
| --------------------- | --------------------------- | ------------------------------------------ |
| `SOLO_LOCAL`          | local workstation           | one developer / private context            |
| `GIT_SYNC_SMALL_TEAM` | derived state remains local | small team sharing canonical Git knowledge |
| `TEAM_NODE`           | one authoritative node      | normal shared-team deployment              |
| `FEDERATED_ORG`       | one authority per node      | independently governed teams/org domains   |

## When to use it

Use a Team Node when multiple authorized users or agents need shared workspace state, common indexes and one database authority.

Use federated organization mode only when separate nodes must remain independently authorized and query each other through the bounded federation contract.

The default configuration is not intended for direct hostile internet or hostile multi-tenant exposure. Add transport security, managed identity/secrets and stronger database isolation before such exposure.

## Configuration

Start from `.env.example`, but replace every credential placeholder. Core runtime settings include:

- `DATABASE_URL`.
- `AKP_RAW_ENDPOINT`, `AKP_RAW_BUCKET` and MinIO credentials.
- `AKP_EXTRACTOR_URL` and `AKP_EXTRACTOR_TOKEN`.
- `AKP_MANAGED_REPO`.
- `AKP_API_TOKEN` and `AKP_API_TOKEN_SCOPES` (programmatic access only; the Web console holds no token).
- Web sign-in: `AKP_WEB_SESSION_IDLE_MINUTES`, `AKP_WEB_SESSION_ABSOLUTE_MINUTES`, `AKP_COOKIE_SECURE`, `AKP_TRUST_PROXY` and the optional `AKP_OIDC_*` settings (see [Web sign-in](#web-sign-in)).
- `AKP_SIGN_UP=open` lets anyone who reaches the console make an account, with an organization, a space and an empty base of their own; nobody else's are visible to them. Without it people come in by invitation. E-mails are not checked, so it is ignored when company sign-in (`AKP_OIDC_*`) is configured, and it takes at most ten attempts per address and hour. Leave it off on a server that only your team should use.
- `AKP_CONTEXT_FABRIC_MODE` and `AKP_CONTEXT_FABRIC_NODE_ID` for shared deployments.
- `AKP_VECTOR_ENABLED`, `AKP_SOURCE_VECTOR_ENABLED` and `AKP_EMBEDDING_PROVIDER` for search by meaning, and `AKP_ENTITY_GRAPH_ENABLED` for the entity graph. The Team Node files turn them on with a small local model, downloaded once to `AKP_MODEL_CACHE_DIR`.
- `AKP_CREDENTIALS_KEY`, which opens the tokens and keys pasted in the console (`openssl rand -hex 32`). Keep a copy apart from the backups: without it every tool has to be connected again.
- `AKP_CONNECTOR_CREDENTIALS`, which organization or space may use each server variable that holds the token of a connector; needed when several organizations share the server and one names such a variable ([connectors](connector-contract.md)).
- OpenTelemetry exporter settings when telemetry is required.

Legacy knowledge compilation can use `AKP_LLM_PROVIDER`, `AKP_LLM_BASE_URL`, `AKP_LLM_MODEL` and related timeout/retry settings. Role-policy routing additionally supports explicit endpoint references and residency classification; endpoint credentials remain deployment secrets and are not persisted in policy.

For federated peers, PostgreSQL stores only a `credentialRef` naming an environment variable. The referenced secret is resolved by the API process and is not returned by peer APIs.

## Normal workflow

1. Install dependencies with the frozen lockfile.
2. Start PostgreSQL, MinIO and the extractor.
3. Apply migrations before starting writable services.
4. Provision scoped credentials for programmatic clients, and set a Web console password for each person (`akp-operator user set-password --email ...`) or configure OIDC.
5. Start API, worker and Web from the same product revision.
6. Verify liveness/readiness and run `pnpm akp-operator doctor --format human`.
7. Import or register approved vaults and sources.
8. Enable optional providers only after endpoint, trust and residency requirements are configured.
9. Configure backup and restore verification before treating the node as shared operational state.

For a Team Node, the API and worker claim the configured node identity in PostgreSQL. A different identity cannot silently adopt the database.

## Security and governance boundaries

Services bind to loopback by default in workstation use. Publishing ports on a routable interface is an operator decision and should sit behind transport security.

Tokens are scoped by space, path and permission. Do not use an administrative whole-space token for normal agent traffic.

Raw source bytes and provider output have no publication authority. Canonical knowledge still requires governed review and Git publication.

Model residency is enforced from the most restrictive applicable source/data, organization, space and profile boundary. Organization policy is an enterprise-wide upper constraint; a space or source may tighten it further, while role configuration and fallback preference can never relax it. An endpoint registered as externally allowed cannot satisfy a local-only route merely because a model policy is mislabeled.

Do not place provider API keys, federation bearer tokens or signed URLs in persisted policy or diagnostics.

## Web sign-in

A Web (human) session is created only by interactive sign-in; an API token can never be exchanged for one (`POST /v1/auth/session` answers `410 WEB_SESSION_TOKEN_EXCHANGE_REMOVED`). Two methods exist:

- **Local account password**, always available. The operator sets it on the node with `akp-operator user set-password --email <email>` (prompted or piped, never an argument). Passwords are stored as scrypt hashes (N=2^17, r=8, p=1); sign-in is throttled per account and per client address with exponential lockout, and an unknown e-mail is answered like a wrong password.
- **OIDC**, off unless `AKP_OIDC_ISSUER` is set. Authorization code flow with PKCE (S256), single-use state bound to the starting browser, and nonce, issuer, audience and expiry checks on the ID token. Provider metadata comes from the issuer's discovery document; nothing is provider-specific.

| Setting                          | Meaning                                                                                       |
| -------------------------------- | --------------------------------------------------------------------------------------------- |
| `AKP_OIDC_ISSUER`                | Issuer URL exactly as the provider states it (HTTPS; plain HTTP only on loopback).            |
| `AKP_OIDC_CLIENT_ID`             | Client registered for the Web console.                                                        |
| `AKP_OIDC_REDIRECT_URI`          | The console callback, `https://<console>/api/auth/oidc/callback`, registered at the provider. |
| `AKP_OIDC_CLIENT_SECRET_ENV`     | Name of the environment variable holding the client secret; omit for a public client.         |
| `AKP_OIDC_ALLOWED_EMAIL_DOMAINS` | Comma-separated domains whose verified e-mail maps to an existing user with the same e-mail.  |
| `AKP_OIDC_SCOPES`                | Defaults to `openid email profile`.                                                           |
| `AKP_OIDC_DISPLAY_NAME`          | Label of the sign-in button.                                                                  |

A provider subject maps to an existing AKP user through a recorded link (`akp-operator user link-oidc --email --issuer --subject`) or, on first sign-in, a verified e-mail in an allowed domain, which is then recorded as the link. Users are never created from the provider; grant memberships as usual. A partial OIDC configuration stops the API at start-up.

Behind a reverse proxy, set `AKP_COOKIE_SECURE=true` (or serve over HTTPS) and list the proxy in `AKP_TRUST_PROXY` so sign-in throttling sees client addresses; the Team Node compose file trusts its private network.

## A node on the internet

`ops/public/docker-compose.yml` puts a Team Node on the internet: Caddy asks for the certificate and renews it, only ports 80 and 443 are open, every password is generated, and a backup is made each day. It needs a Linux server with Docker Compose 2.24 or later and a domain that points to it. No GPU and no model key are needed: by default each person's assistant writes the answers, and a space can choose another model.

```bash
git clone <this repository> akp && cd akp
sh ops/public/setup.sh akp.example.com you@example.com
sh ops/public/node.sh password admin@localhost
```

| To                     | Run                                            |
| ---------------------- | ---------------------------------------------- |
| See how it is          | `sh ops/public/node.sh status`, or `logs`      |
| Make a backup now      | `sh ops/public/node.sh backup`                 |
| Put one back           | `sh ops/public/node.sh restore <name> replace` |
| Update, after a backup | `sh ops/public/node.sh update`                 |

- `.env.public` holds the passwords and is not in Git. Keep a copy away from the server.
- Backups are in `backups/node`, the last 14, each with the database, the original files and the approved knowledge of the same moment. **They are on the same server until you copy them elsewhere**, and they are not encrypted.
- A local model has to listen on the loopback address of the API, so in this arrangement use assistants or a hosted model.
- Open only 80 and 443 in the firewall of the provider, and 22 for yourself.

To try AKP online from a computer that already runs it, without a server, a domain or an account: `pwsh ops/public/try-online.ps1`. It uses a temporary Cloudflare address, which changes each time and lasts while the command runs. Whoever has the address reaches the sign-in page, so use strong passwords. Cloudflare sees the traffic.

## Degraded and offline behavior

The API exposes liveness separately from readiness. PostgreSQL, object storage or extractor outages can make readiness fail while the process remains alive.

Optional retrieval/model channels may degrade when the active policy allows it. Model fallback is attempted only when the failing route permits safe degradation and the fallback already satisfies the effective residency requirement.

Federation peer failure is isolated by timeout, bounded response size and a durable circuit breaker. Local results remain usable for optional peers unless the caller explicitly requires every peer.

## Failure and recovery

Backups contain PostgreSQL, MinIO data, a managed Git bundle when configured, and non-secret configuration metadata. Restore validation checks hashes, migration inventory, durable state tables and a rebuildable lexical projection.

Run `pnpm akp-operator doctor --format human` after restart or restore. Rebuild derived projections when the restore manifest declares `REBUILD_DERIVED_PROJECTIONS`.

OpenTelemetry collector failure must not make core product functions unavailable. When a reliable collector health endpoint is configured, doctor reports it separately.

## Example

A shared engineering deployment can run one Team Node with local document extraction, vector retrieval enabled and knowledge compilation routed to an organization-approved endpoint. Sensitive sources marked `LOCAL_ONLY` still bypass that external route and use only a compatible local model candidate or an explicit non-generative fallback.

## Limitations

Database row-level security is not the primary isolation boundary. Backup encryption, remote replication, WORM storage, MFA (beyond what an OIDC provider enforces) and public-edge hardening remain deployment responsibilities.

Provider cost ceilings and exact input-token limits are enforced only when the provider integration can supply reliable accounting/tokenization; unsupported precision requirements fail closed rather than using guessed token counts.
