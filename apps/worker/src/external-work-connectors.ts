import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type {
  SourceConnectorCheckpoint,
  SourceConnectorFetchInput,
  SourceConnectorObject,
  SourceConnectorPort,
  SourceConnectorPullInput,
  SourceConnectorScope,
  SourceConnectorWebhookRequest,
  SourceConnectorWebhookVerification,
} from "@akp/domain";

export type ProviderHealthState = "AVAILABLE" | "DEGRADED" | "UNAVAILABLE";

export interface ProviderHealth {
  state: ProviderHealthState;
  observedAt: string;
  reason?: string;
}

type FetchLike = typeof fetch;

/**
 * A provider refused a request because a rate limit is exhausted. The
 * provider-pull sync reports it as DEGRADED and holds its checkpoint, so the
 * next sync re-reads the same window instead of losing objects.
 */
export class ProviderRateLimitedError extends Error {
  constructor(
    code: string,
    /** When the provider says requests may resume, if it said so. */
    readonly retryAt: string | null,
  ) {
    super(code);
    this.name = "ProviderRateLimitedError";
  }
}

function isoCheckpoint(value = new Date()): SourceConnectorCheckpoint {
  return { kind: "OPAQUE_CURSOR", value: value.toISOString() };
}

function boundedLimit(value: number | undefined): number {
  return Math.max(1, Math.min(100, value ?? 50));
}

const PROVIDER_POLL_OVERLAP_MS = 5 * 60 * 1000;

function overlappedCheckpointValue(
  value: string | undefined,
  overlapMs = PROVIDER_POLL_OVERLAP_MS,
): string | undefined {
  if (!value) return undefined;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Date(parsed.getTime() - overlapMs).toISOString();
}

function jiraRelativeLookback(
  from: string | undefined,
  target: string,
): string | undefined {
  if (!from) return undefined;
  const fromMs = new Date(from).getTime();
  const targetMs = new Date(target).getTime();
  if (!Number.isFinite(fromMs) || !Number.isFinite(targetMs)) return undefined;
  const minutes = Math.max(1, Math.ceil((targetMs - fromMs) / 60_000) + 1);
  return `-${minutes}m`;
}

function sourceVersionWithinWindow(
  sourceVersion: string,
  from: string | undefined,
  target: string,
): boolean {
  const sourceMs = new Date(sourceVersion).getTime();
  const fromMs = from ? new Date(from).getTime() : Number.NEGATIVE_INFINITY;
  const targetMs = new Date(target).getTime();
  if (!Number.isFinite(sourceMs) || !Number.isFinite(targetMs)) return true;
  const boundedFrom = Number.isFinite(fromMs)
    ? fromMs
    : Number.NEGATIVE_INFINITY;
  return sourceMs >= boundedFrom && sourceMs <= targetMs;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function header(
  headers: Readonly<Record<string, string | string[] | undefined>>,
  name: string,
): string | undefined {
  const value = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function jsonObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function jiraIssueToObject(
  issue: Record<string, unknown>,
  baseUrl: string,
): SourceConnectorObject {
  const fields = jsonObject(issue.fields);
  const project = jsonObject(fields.project);
  const security = jsonObject(fields.security);
  const assignee = jsonObject(fields.assignee);
  const status = jsonObject(fields.status);
  const id = stringValue(issue.id) ?? stringValue(issue.key);
  const key = stringValue(issue.key) ?? id;
  const updated = stringValue(fields.updated);
  if (!id || !key || !updated) throw new Error("JIRA_ISSUE_IDENTITY_INVALID");
  const aclFingerprint = sha256(
    JSON.stringify({
      projectId: stringValue(project.id) ?? null,
      securityId: stringValue(security.id) ?? null,
    }),
  );
  return {
    objectId: id,
    objectType: "ISSUE",
    sourceSystem: "jira",
    sourceVersion: updated,
    operation: "UPSERT",
    ...(stringValue(fields.summary)
      ? { title: stringValue(fields.summary)! }
      : {}),
    contentTrust: "UNTRUSTED_EXTERNAL",
    permissions: {
      fidelity: "SOURCE_ACL_MAPPED",
      uncertain: true,
      aclFingerprint,
    },
    attachments: [],
    metadata: {
      provider: "jira",
      providerVerified: true,
      key,
      canonicalUrl: `${baseUrl.replace(/\/$/u, "")}/browse/${encodeURIComponent(key)}`,
      updatedAt: updated,
      status: stringValue(status.name) ?? null,
      projectId: stringValue(project.id) ?? null,
      assigneeAccountId: stringValue(assignee.accountId) ?? null,
      aclBasis: "API_VISIBILITY_PLUS_PROJECT_SECURITY_HINTS",
    },
  };
}

export interface JiraCloudSourceConnectorOptions {
  baseUrl: string;
  authorizationHeader: string;
  jql?: string;
  fetchImpl?: FetchLike;
  webhookVerifier?: (
    request: SourceConnectorWebhookRequest,
  ) => Promise<boolean> | boolean;
  webhookEnabled?: boolean;
  freshnessSlaSeconds?: number;
}

export class JiraCloudSourceConnector implements SourceConnectorPort {
  private readonly fetchImpl: FetchLike;

  constructor(private readonly options: JiraCloudSourceConnectorOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  describe() {
    return {
      schemaVersion: 1 as const,
      connectorId: "jira-cloud",
      sourceSystem: "jira",
      objectTypes: ["ISSUE"],
      incremental: {
        cursor: true,
        webhook: Boolean(this.options.webhookVerifier),
      },
      permissionFidelity: "SOURCE_ACL_MAPPED" as const,
      replication: "REFERENCE" as const,
      dataResidency: "EXTERNAL" as const,
      attachments: { supported: false },
      rateLimit: { kind: "NONE" as const },
      checkpointModel: "OPAQUE_CURSOR" as const,
      deletionPropagation: "NONE" as const,
      sourceVersioning: true,
      freshnessSlaSeconds: this.options.freshnessSlaSeconds ?? 300,
      contentTrust: "UNTRUSTED_EXTERNAL" as const,
    };
  }

  async checkpoint(
    _scope: SourceConnectorScope,
  ): Promise<SourceConnectorCheckpoint> {
    return isoCheckpoint();
  }

  async *pull(
    input: SourceConnectorPullInput,
  ): AsyncIterable<SourceConnectorObject> {
    const from = overlappedCheckpointValue(input.from?.value);
    const target = input.target.value;
    const relativeLookback = jiraRelativeLookback(from, target);
    let nextPageToken: string | undefined;
    do {
      const clauses = [
        this.options.jql?.trim() ? `(${this.options.jql.trim()})` : "",
        relativeLookback ? `updated >= "${relativeLookback}"` : "",
      ].filter(Boolean);
      // Jira refuses a search without any limit, as the first one of every
      // project would be.
      if (!clauses.length) clauses.push('updated >= "1970-01-02"');
      const response = await this.request("/rest/api/3/search/jql", {
        method: "POST",
        body: JSON.stringify({
          jql: `${clauses.join(" AND ")} ORDER BY updated ASC, key ASC`,
          maxResults: boundedLimit(input.pageSize),
          ...(nextPageToken ? { nextPageToken } : {}),
          fields: [
            "summary",
            "updated",
            "status",
            "project",
            "security",
            "assignee",
          ],
        }),
      });
      const issues = Array.isArray(response.issues) ? response.issues : [];
      for (const issue of issues) {
        const object = jiraIssueToObject(
          jsonObject(issue),
          this.options.baseUrl,
        );
        if (!sourceVersionWithinWindow(object.sourceVersion, from, target)) {
          continue;
        }
        yield object;
      }
      nextPageToken = stringValue(response.nextPageToken);
    } while (nextPageToken);
  }

  async fetchById(
    input: SourceConnectorFetchInput,
  ): Promise<SourceConnectorObject | null> {
    const response = await this.fetchImpl(
      `${this.options.baseUrl.replace(/\/$/u, "")}/rest/api/3/issue/${encodeURIComponent(input.objectId)}?fields=summary,updated,status,project,security,assignee`,
      {
        headers: {
          accept: "application/json",
          authorization: this.options.authorizationHeader,
        },
      },
    );
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`JIRA_HTTP_${response.status}`);
    const issue = jiraIssueToObject(
      jsonObject(await response.json()),
      this.options.baseUrl,
    );
    const jql = this.options.jql?.trim();
    if (!jql) return issue;
    // The key may still read an issue that left what the connection reads: a
    // project taken off it, or another one the issue was moved to.
    const { issues } = await this.request("/rest/api/3/search/jql", {
      method: "POST",
      body: JSON.stringify({
        jql: `(${jql}) AND id = ${JSON.stringify(issue.objectId)}`,
        maxResults: 1,
        fields: ["updated"],
      }),
    });
    if (!Array.isArray(issues)) throw new Error("JIRA_ISSUE_READ_INVALID");
    return issues.length ? issue : null;
  }

  async verifyWebhook(
    request: SourceConnectorWebhookRequest,
  ): Promise<SourceConnectorWebhookVerification> {
    if (!this.options.webhookVerifier) {
      return { accepted: false, reason: "JIRA_WEBHOOK_VERIFIER_REQUIRED" };
    }
    const accepted = await this.options.webhookVerifier(request);
    if (!accepted)
      return { accepted: false, reason: "JIRA_WEBHOOK_SIGNATURE_INVALID" };
    const payload = jsonObject(
      JSON.parse(Buffer.from(request.rawBody).toString("utf8")),
    );
    const issue = jsonObject(payload.issue);
    const eventId =
      header(request.headers, "x-atlassian-webhook-identifier") ??
      stringValue(payload.webhookEvent) ??
      stringValue(issue.id);
    return {
      accepted: true,
      ...(eventId ? { eventId } : {}),
      checkpoint: isoCheckpoint(),
    };
  }

  async health(): Promise<ProviderHealth> {
    const observedAt = new Date().toISOString();
    try {
      await this.request("/rest/api/3/myself", { method: "GET" });
      return { state: "AVAILABLE", observedAt };
    } catch (error) {
      return {
        state: "UNAVAILABLE",
        observedAt,
        reason: error instanceof Error ? error.message : "JIRA_UNAVAILABLE",
      };
    }
  }

  private async request(
    path: string,
    init: RequestInit,
  ): Promise<Record<string, unknown>> {
    const response = await this.fetchImpl(
      `${this.options.baseUrl.replace(/\/$/u, "")}${path}`,
      {
        ...init,
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          authorization: this.options.authorizationHeader,
          ...(init.headers ?? {}),
        },
      },
    );
    if (!response.ok) throw new Error(`JIRA_HTTP_${response.status}`);
    return jsonObject(await response.json());
  }
}

const LINEAR_ISSUE_FIELDS = `
  id identifier title updatedAt url trashed archivedAt
  team{id key}
  state{name}
  assignee{id}
`;

/** The later of two provider timestamps, as an ISO string. */
function laterTimestamp(first: string, second: string | undefined): string {
  if (!second) return first;
  const firstMs = Date.parse(first);
  const secondMs = Date.parse(second);
  if (!Number.isFinite(secondMs)) return first;
  if (!Number.isFinite(firstMs) || secondMs > firstMs) {
    return new Date(secondMs).toISOString();
  }
  return first;
}

function linearIssueToObject(
  issue: Record<string, unknown>,
): SourceConnectorObject {
  const id = stringValue(issue.id);
  const identifier = stringValue(issue.identifier);
  const updatedAt = stringValue(issue.updatedAt);
  if (!id || !identifier || !updatedAt) {
    throw new Error("LINEAR_ISSUE_IDENTITY_INVALID");
  }
  const archivedAt = stringValue(issue.archivedAt);
  if (issue.trashed === true || archivedAt) {
    // Trashing or archiving is an explicit provider lifecycle signal: the
    // projection becomes a tombstone. The version is the later of the edit
    // and archive timestamps so it supersedes the last visible observation.
    const sourceVersion = laterTimestamp(updatedAt, archivedAt);
    return {
      objectId: id,
      objectType: "ISSUE",
      sourceSystem: "linear",
      sourceVersion,
      operation: "DELETE",
      contentTrust: "UNTRUSTED_EXTERNAL",
      permissions: {
        fidelity: "SOURCE_ACL_MAPPED",
        uncertain: true,
      },
      attachments: [],
      metadata: {
        provider: "linear",
        providerVerified: true,
        identifier,
        updatedAt: sourceVersion,
        trashed: issue.trashed === true,
        archivedAt: archivedAt ?? null,
      },
    };
  }
  const team = jsonObject(issue.team);
  const state = jsonObject(issue.state);
  const assignee = jsonObject(issue.assignee);
  const aclFingerprint = sha256(
    JSON.stringify({ teamId: stringValue(team.id) ?? null }),
  );
  return {
    objectId: id,
    objectType: "ISSUE",
    sourceSystem: "linear",
    sourceVersion: updatedAt,
    operation: "UPSERT",
    ...(stringValue(issue.title) ? { title: stringValue(issue.title)! } : {}),
    contentTrust: "UNTRUSTED_EXTERNAL",
    permissions: {
      fidelity: "SOURCE_ACL_MAPPED",
      uncertain: true,
      aclFingerprint,
    },
    attachments: [],
    metadata: {
      provider: "linear",
      providerVerified: true,
      identifier,
      canonicalUrl: stringValue(issue.url) ?? null,
      updatedAt,
      teamId: stringValue(team.id) ?? null,
      teamKey: stringValue(team.key) ?? null,
      status: stringValue(state.name) ?? null,
      assigneeId: stringValue(assignee.id) ?? null,
      aclBasis: "API_VISIBILITY_PLUS_TEAM_SCOPE_HINTS",
    },
  };
}

export interface LinearSourceConnectorOptions {
  authorizationHeader: string;
  /** Only these teams; every team the key sees when it is not said. */
  teams?: readonly string[];
  endpoint?: string;
  webhookSecret?: string;
  webhookEnabled?: boolean;
  fetchImpl?: FetchLike;
  freshnessSlaSeconds?: number;
  now?: () => number;
}

export class LinearSourceConnector implements SourceConnectorPort {
  private readonly fetchImpl: FetchLike;
  private readonly endpoint: string;

  constructor(private readonly options: LinearSourceConnectorOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.endpoint = options.endpoint ?? "https://api.linear.app/graphql";
  }

  describe() {
    return {
      schemaVersion: 1 as const,
      connectorId: "linear",
      sourceSystem: "linear",
      objectTypes: ["ISSUE"],
      incremental: {
        cursor: true,
        webhook:
          this.options.webhookEnabled === true ||
          Boolean(this.options.webhookSecret),
      },
      permissionFidelity: "SOURCE_ACL_MAPPED" as const,
      replication: "REFERENCE" as const,
      dataResidency: "EXTERNAL" as const,
      attachments: { supported: false },
      rateLimit: { kind: "DECLARED" as const, requestsPerMinute: 40 },
      checkpointModel: "OPAQUE_CURSOR" as const,
      deletionPropagation: "TOMBSTONE" as const,
      sourceVersioning: true,
      freshnessSlaSeconds: this.options.freshnessSlaSeconds ?? 300,
      contentTrust: "UNTRUSTED_EXTERNAL" as const,
    };
  }

  async checkpoint(
    _scope: SourceConnectorScope,
  ): Promise<SourceConnectorCheckpoint> {
    return isoCheckpoint();
  }

  async *pull(
    input: SourceConnectorPullInput,
  ): AsyncIterable<SourceConnectorObject> {
    let after: string | null = null;
    const from = overlappedCheckpointValue(input.from?.value);
    do {
      const data = await this.graphql(
        `query Issues(
          $first:Int!,$after:String,$filter:IssueFilter,$includeArchived:Boolean
        ){
          issues(
            first:$first,
            after:$after,
            orderBy:updatedAt,
            filter:$filter,
            includeArchived:$includeArchived
          ){
            nodes{${LINEAR_ISSUE_FIELDS}}
            pageInfo{hasNextPage endCursor}
          }
        }`,
        {
          first: boundedLimit(input.pageSize),
          after,
          // Incremental pulls include archived and trashed issues so their
          // deletion reaches the projection as a tombstone. The first pull
          // reads only live issues: there is nothing to tombstone yet.
          includeArchived: Boolean(from),
          // Without a checkpoint the first pull reads every issue up to the
          // target: Linear matches nothing for `gt: null`, and the
          // checkpoint would then skip every issue that already existed.
          filter: {
            updatedAt: {
              ...(from ? { gt: from } : {}),
              lte: input.target.value,
            },
            ...this.teamFilter(),
          },
        },
      );
      const issues = jsonObject(data.issues);
      const nodes = Array.isArray(issues.nodes) ? issues.nodes : [];
      for (const issue of nodes) yield linearIssueToObject(jsonObject(issue));
      const pageInfo = jsonObject(issues.pageInfo);
      after =
        pageInfo.hasNextPage === true
          ? (stringValue(pageInfo.endCursor) ?? null)
          : null;
    } while (after);
  }

  /** An issue of a team that is not read any more is missing, as a pull has it. */
  private teamFilter() {
    return this.options.teams?.length
      ? { team: { id: { in: [...this.options.teams] } } }
      : {};
  }

  async fetchById(
    input: SourceConnectorFetchInput,
  ): Promise<SourceConnectorObject | null> {
    // As a search: `issue(id:)` answers a deleted issue, or one the key no
    // longer sees, with an error, which would read as an outage.
    const data = await this.graphql(
      `query Issue($filter:IssueFilter!){
        issues(first:1,filter:$filter,includeArchived:true){
          nodes{${LINEAR_ISSUE_FIELDS}}
        }
      }`,
      { filter: { id: { eq: input.objectId }, ...this.teamFilter() } },
    );
    const { nodes } = jsonObject(data.issues);
    if (!Array.isArray(nodes)) throw new Error("LINEAR_ISSUE_READ_INVALID");
    return nodes.length ? linearIssueToObject(jsonObject(nodes[0])) : null;
  }

  async verifyWebhook(
    request: SourceConnectorWebhookRequest,
  ): Promise<SourceConnectorWebhookVerification> {
    const secret = this.options.webhookSecret;
    if (!secret)
      return { accepted: false, reason: "LINEAR_WEBHOOK_SECRET_REQUIRED" };
    const signature = header(request.headers, "linear-signature");
    if (!signature || !/^[a-f0-9]{64}$/iu.test(signature)) {
      return { accepted: false, reason: "LINEAR_WEBHOOK_SIGNATURE_INVALID" };
    }
    const computed = createHmac("sha256", secret)
      .update(request.rawBody)
      .digest();
    const supplied = Buffer.from(signature, "hex");
    if (
      supplied.length !== computed.length ||
      !timingSafeEqual(supplied, computed)
    ) {
      return { accepted: false, reason: "LINEAR_WEBHOOK_SIGNATURE_INVALID" };
    }
    const payload = jsonObject(
      JSON.parse(Buffer.from(request.rawBody).toString("utf8")),
    );
    const webhookTimestamp = Number(payload.webhookTimestamp);
    const now = this.options.now?.() ?? Date.now();
    if (
      !Number.isFinite(webhookTimestamp) ||
      Math.abs(now - webhookTimestamp) > 60_000
    ) {
      return { accepted: false, reason: "LINEAR_WEBHOOK_TIMESTAMP_INVALID" };
    }
    const eventId =
      header(request.headers, "linear-delivery") ??
      stringValue(payload.id) ??
      stringValue(jsonObject(payload.data).id);
    return {
      accepted: true,
      ...(eventId ? { eventId } : {}),
      checkpoint: isoCheckpoint(new Date(webhookTimestamp)),
    };
  }

  async health(): Promise<ProviderHealth> {
    const observedAt = new Date().toISOString();
    try {
      await this.graphql("query Viewer { viewer { id } }", {});
      return { state: "AVAILABLE", observedAt };
    } catch (error) {
      return {
        state: "UNAVAILABLE",
        observedAt,
        reason: error instanceof Error ? error.message : "LINEAR_UNAVAILABLE",
      };
    }
  }

  private async graphql(
    query: string,
    variables: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const response = await this.fetchImpl(this.endpoint, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        authorization: this.options.authorizationHeader,
      },
      body: JSON.stringify({ query, variables }),
    });
    if (!response.ok) throw new Error(`LINEAR_HTTP_${response.status}`);
    const payload = jsonObject(await response.json());
    if (Array.isArray(payload.errors) && payload.errors.length > 0) {
      const code = stringValue(jsonObject(payload.errors[0]).message);
      throw new Error(code ? `LINEAR_GRAPHQL_${code}` : "LINEAR_GRAPHQL_ERROR");
    }
    return jsonObject(payload.data);
  }
}

/** The only GitHub endpoint the adapter talks to. */
export const GITHUB_API_BASE_URL = "https://api.github.com";
/** `owner/repo`, as GitHub permits them; stored lowercase. */
export const GITHUB_REPOSITORY_PATTERN =
  /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/u;
/** Upper bound on the untrusted issue or pull request body kept as content. */
export const GITHUB_CONTENT_MAX_CHARS = 32_000;

const GITHUB_OBJECT_ID = /^([^#\s]+\/[^#\s]+)#([1-9][0-9]{0,9})$/u;

export function normalizeGitHubRepository(value: string): string | null {
  const trimmed = value.trim();
  if (!GITHUB_REPOSITORY_PATTERN.test(trimmed)) return null;
  const [, name] = trimmed.split("/");
  if (name === "." || name === "..") return null;
  return trimmed.toLowerCase();
}

/** Stable projection identity: the repository and the issue number. */
export function gitHubObjectId(repository: string, number: number): string {
  return `${repository.toLowerCase()}#${number}`;
}

interface GitHubRepositoryInfo {
  fullName: string;
  id: string | null;
  visibility: string;
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;
}

function idValue(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return stringValue(value) ?? null;
}

function gitHubIssueToObject(
  issue: Record<string, unknown>,
  repository: GitHubRepositoryInfo,
): SourceConnectorObject {
  const number = positiveInteger(issue.number);
  const updatedAt = stringValue(issue.updated_at);
  if (!number || !updatedAt || !Number.isFinite(Date.parse(updatedAt))) {
    throw new Error("GITHUB_ISSUE_IDENTITY_INVALID");
  }
  const pullRequest =
    issue.pull_request && typeof issue.pull_request === "object"
      ? jsonObject(issue.pull_request)
      : null;
  const state = stringValue(issue.state) ?? null;
  const mergedAt = pullRequest
    ? (stringValue(pullRequest.merged_at) ?? null)
    : null;
  // Closed, merged and reopened are statuses of a live object, never deletion.
  const status = mergedAt ? "merged" : state;
  const rawBody = typeof issue.body === "string" ? issue.body : "";
  const content = rawBody.slice(0, GITHUB_CONTENT_MAX_CHARS);
  const labels = (Array.isArray(issue.labels) ? issue.labels : [])
    .map((label) =>
      typeof label === "string" ? label : stringValue(jsonObject(label).name),
    )
    .filter((label): label is string => Boolean(label));
  const assignees = (Array.isArray(issue.assignees) ? issue.assignees : [])
    .map((assignee) => idValue(jsonObject(assignee).id))
    .filter((id): id is string => Boolean(id));
  const publicRepository = repository.visibility === "public";
  return {
    objectId: gitHubObjectId(repository.fullName, number),
    objectType: pullRequest ? "PULL_REQUEST" : "ISSUE",
    sourceSystem: "github",
    sourceVersion: updatedAt,
    operation: "UPSERT",
    ...(stringValue(issue.title) ? { title: stringValue(issue.title)! } : {}),
    ...(content ? { content, contentType: "text/markdown" } : {}),
    contentTrust: "UNTRUSTED_EXTERNAL",
    permissions: {
      fidelity: "SOURCE_ACL_MAPPED",
      // A public repository is readable by anyone; a private or internal one
      // is limited to collaborators AKP does not enumerate.
      uncertain: !publicRepository,
      aclFingerprint: sha256(
        JSON.stringify({
          repositoryId: repository.id,
          visibility: repository.visibility,
        }),
      ),
    },
    attachments: [],
    metadata: {
      provider: "github",
      providerVerified: true,
      repository: repository.fullName,
      repositoryId: repository.id,
      repositoryVisibility: repository.visibility,
      number,
      issueId: idValue(issue.id),
      kind: pullRequest ? "PULL_REQUEST" : "ISSUE",
      canonicalUrl: stringValue(issue.html_url) ?? null,
      updatedAt,
      status,
      state,
      stateReason: stringValue(issue.state_reason) ?? null,
      mergedAt,
      labels,
      assigneeIds: assignees,
      authorId: idValue(jsonObject(issue.user).id),
      contentTruncated: rawBody.length > content.length,
      aclBasis: "API_VISIBILITY_PLUS_REPOSITORY_VISIBILITY",
    },
  };
}

function hasNextLink(linkHeader: string | null): boolean {
  return Boolean(linkHeader && /<[^>]+>\s*;\s*rel="next"/u.test(linkHeader));
}

function secondsBefore(value: string, seconds: number): string {
  return new Date(Date.parse(value) - seconds * 1000).toISOString();
}

export interface GitHubSourceConnectorOptions {
  authorizationHeader: string;
  /** Configured `owner/repo` names; the adapter reads nothing else. */
  repositories: readonly string[];
  fetchImpl?: FetchLike;
  freshnessSlaSeconds?: number;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  /** Longest rate-limit wait the adapter sleeps through before degrading. */
  maxRateLimitWaitMs?: number;
}

/**
 * Read-only GitHub issue and pull request references over REST v3.
 *
 * REST rather than GraphQL: the issues listing returns issues and pull
 * requests of a repository together with `since`/`sort=updated` filtering,
 * and the single-issue read distinguishes a deleted issue (410 Gone) from an
 * issue the credential cannot see (404) or one moved elsewhere (301). GraphQL
 * reports all three as a `null` node.
 */
export class GitHubSourceConnector implements SourceConnectorPort {
  private readonly fetchImpl: FetchLike;
  private readonly repositories: string[];
  private readonly repositoryCache = new Map<
    string,
    GitHubRepositoryInfo | null
  >();
  private readonly now: () => number;
  private readonly sleep: (milliseconds: number) => Promise<void>;

  constructor(private readonly options: GitHubSourceConnectorOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
    this.sleep =
      options.sleep ??
      ((milliseconds) =>
        new Promise((resolve) => setTimeout(resolve, milliseconds)));
    const repositories = options.repositories.map((repository) =>
      normalizeGitHubRepository(repository),
    );
    if (
      repositories.length === 0 ||
      repositories.some((repository) => repository === null)
    ) {
      throw new Error("GITHUB_REPOSITORIES_INVALID");
    }
    this.repositories = [...new Set(repositories as string[])];
  }

  describe() {
    return {
      schemaVersion: 1 as const,
      connectorId: "github",
      sourceSystem: "github",
      objectTypes: ["ISSUE", "PULL_REQUEST"],
      incremental: { cursor: true, webhook: false },
      permissionFidelity: "SOURCE_ACL_MAPPED" as const,
      replication: "REFERENCE" as const,
      dataResidency: "EXTERNAL" as const,
      attachments: { supported: false },
      rateLimit: { kind: "DECLARED" as const, requestsPerMinute: 80 },
      checkpointModel: "OPAQUE_CURSOR" as const,
      deletionPropagation: "TOMBSTONE" as const,
      sourceVersioning: true,
      freshnessSlaSeconds: this.options.freshnessSlaSeconds ?? 300,
      contentTrust: "UNTRUSTED_EXTERNAL" as const,
    };
  }

  async checkpoint(
    _scope: SourceConnectorScope,
  ): Promise<SourceConnectorCheckpoint> {
    return isoCheckpoint(new Date(this.now()));
  }

  async *pull(
    input: SourceConnectorPullInput,
  ): AsyncIterable<SourceConnectorObject> {
    const from = overlappedCheckpointValue(input.from?.value);
    const target = input.target.value;
    const perPage = boundedLimit(input.pageSize);
    for (const repository of this.repositories) {
      const info = await this.repository(repository);
      // A repository the credential can no longer read yields nothing; the
      // point-read recheck withholds its projections instead of stalling
      // every other configured repository.
      if (!info) continue;
      // Without a checkpoint the first pull reads every existing issue.
      let since = from;
      let page = 1;
      const seen = new Set<string>();
      for (;;) {
        const query = new URLSearchParams({
          state: "all",
          sort: "updated",
          direction: "asc",
          per_page: String(perPage),
          page: String(page),
          ...(since ? { since } : {}),
        });
        const response = await this.send(
          `/repos/${repository}/issues?${query.toString()}`,
        );
        if (this.lostAccess(response.status)) break;
        if (!response.ok) throw new Error(`GITHUB_HTTP_${response.status}`);
        const payload = (await response.json()) as unknown;
        const items = Array.isArray(payload) ? payload : [];
        let pastTarget = false;
        let lastUpdatedAt: string | undefined;
        for (const item of items) {
          const object = gitHubIssueToObject(jsonObject(item), info);
          lastUpdatedAt = object.sourceVersion;
          const key = `${object.objectId}@${object.sourceVersion}`;
          if (seen.has(key)) continue;
          seen.add(key);
          if (Date.parse(object.sourceVersion) > Date.parse(target)) {
            pastTarget = true;
            break;
          }
          if (!sourceVersionWithinWindow(object.sourceVersion, from, target)) {
            continue;
          }
          yield object;
        }
        if (
          pastTarget ||
          !lastUpdatedAt ||
          !hasNextLink(response.headers.get("link"))
        ) {
          break;
        }
        // Page numbers shift when an issue is edited mid-read, which would
        // silently skip the issue that slides onto an already read page. The
        // read restarts from the last seen update time instead (one second
        // early, because GitHub compares `since` at second resolution) and
        // drops what it already yielded; only a page whose items all share
        // one second falls back to the next page number.
        const nextSince = secondsBefore(lastUpdatedAt, 1);
        if (!since || Date.parse(nextSince) > Date.parse(since)) {
          since = nextSince;
          page = 1;
        } else {
          page += 1;
        }
      }
    }
  }

  async fetchById(
    input: SourceConnectorFetchInput,
  ): Promise<SourceConnectorObject | null> {
    const match = GITHUB_OBJECT_ID.exec(input.objectId);
    const repository = match ? normalizeGitHubRepository(match[1]!) : null;
    if (!match || !repository) throw new Error("GITHUB_OBJECT_ID_INVALID");
    // An object of a repository the connector no longer reads is out of
    // scope: withheld, not deleted.
    if (!this.repositories.includes(repository)) return null;
    const info = await this.repository(repository);
    if (!info) return null;
    const number = Number(match[2]);
    const response = await this.send(`/repos/${repository}/issues/${number}`);
    if (response.status === 410) {
      const message =
        stringValue(
          jsonObject(await response.json().catch(() => ({}))).message,
        ) ?? "";
      // 410 also answers for a repository whose issues are disabled; only an
      // explicit deletion becomes a tombstone.
      if (!/\bdeleted\b/iu.test(message)) return null;
      const deletedAt =
        input.checkpoint?.value &&
        Number.isFinite(Date.parse(input.checkpoint.value))
          ? new Date(Date.parse(input.checkpoint.value)).toISOString()
          : new Date(this.now()).toISOString();
      return {
        objectId: gitHubObjectId(repository, number),
        objectType: "ISSUE",
        sourceSystem: "github",
        // GitHub keeps no timestamp for a deleted issue: the deletion is
        // versioned at the observation, which is newer than any edit seen.
        sourceVersion: deletedAt,
        operation: "DELETE",
        contentTrust: "UNTRUSTED_EXTERNAL",
        permissions: { fidelity: "SOURCE_ACL_MAPPED", uncertain: true },
        attachments: [],
        metadata: {
          provider: "github",
          providerVerified: true,
          repository,
          number,
          updatedAt: deletedAt,
          deleted: true,
        },
      };
    }
    // 404 (deleted repository or lost access), 403 without a rate limit and a
    // redirect (issue transferred, repository renamed) are all ambiguous.
    if (this.lostAccess(response.status)) return null;
    if (!response.ok) throw new Error(`GITHUB_HTTP_${response.status}`);
    const object = gitHubIssueToObject(jsonObject(await response.json()), info);
    if (object.objectId !== gitHubObjectId(repository, number)) {
      throw new Error("GITHUB_OBJECT_IDENTITY_MISMATCH");
    }
    return object;
  }

  async health(): Promise<ProviderHealth> {
    const observedAt = new Date(this.now()).toISOString();
    try {
      // The rate-limit endpoint authenticates the credential and does not
      // count against the limit; an exhausted core limit is a backoff.
      const response = await this.send("/rate_limit", { retry: false });
      if (!response.ok) throw new Error(`GITHUB_HTTP_${response.status}`);
      const core = jsonObject(
        jsonObject(jsonObject(await response.json()).resources).core,
      );
      const reset = Number(core.reset) * 1000;
      if (
        core.remaining === 0 &&
        Number.isFinite(reset) &&
        reset > this.now()
      ) {
        return {
          state: "DEGRADED",
          observedAt,
          reason: "GITHUB_RATE_LIMITED",
        };
      }
      return { state: "AVAILABLE", observedAt };
    } catch (error) {
      if (error instanceof ProviderRateLimitedError) {
        return { state: "DEGRADED", observedAt, reason: error.message };
      }
      return {
        state: "UNAVAILABLE",
        observedAt,
        reason: error instanceof Error ? error.message : "GITHUB_UNAVAILABLE",
      };
    }
  }

  /** 404, a non-rate-limit 403 and redirects mean the object is not visible. */
  private lostAccess(status: number): boolean {
    return (
      status === 404 ||
      status === 403 ||
      status === 410 ||
      (status >= 300 && status < 400)
    );
  }

  private async repository(
    repository: string,
  ): Promise<GitHubRepositoryInfo | null> {
    if (this.repositoryCache.has(repository)) {
      return this.repositoryCache.get(repository) ?? null;
    }
    const response = await this.send(`/repos/${repository}`);
    let info: GitHubRepositoryInfo | null = null;
    if (response.ok) {
      const payload = jsonObject(await response.json());
      const visibility =
        stringValue(payload.visibility)?.toLowerCase() ??
        (payload.private === false ? "public" : "private");
      info = { fullName: repository, id: idValue(payload.id), visibility };
    } else if (!this.lostAccess(response.status)) {
      throw new Error(`GITHUB_HTTP_${response.status}`);
    }
    this.repositoryCache.set(repository, info);
    return info;
  }

  /**
   * One authenticated GET against the allowlisted API. A rate-limited answer
   * (primary limit exhausted, secondary limit, 429) is retried after the
   * provider's wait when that wait is short, and otherwise raises
   * `ProviderRateLimitedError`: never treated as absence.
   */
  private async send(
    path: string,
    options: { retry?: boolean } = {},
  ): Promise<Response> {
    const maxWait = this.options.maxRateLimitWaitMs ?? 10_000;
    for (let attempt = 0; ; attempt += 1) {
      const response = await this.fetchImpl(`${GITHUB_API_BASE_URL}${path}`, {
        method: "GET",
        redirect: "manual",
        headers: {
          accept: "application/vnd.github+json",
          authorization: this.options.authorizationHeader,
          "user-agent": "akp-provider-connector",
          "x-github-api-version": "2022-11-28",
        },
      });
      const waitMs = await this.rateLimitWait(response);
      if (waitMs === null) return response;
      if (options.retry !== false && attempt < 2 && waitMs <= maxWait) {
        await this.sleep(Math.max(0, waitMs));
        continue;
      }
      throw new ProviderRateLimitedError(
        "GITHUB_RATE_LIMITED",
        new Date(this.now() + Math.max(0, waitMs)).toISOString(),
      );
    }
  }

  /** Milliseconds to wait when the response is a rate limit, else null. */
  private async rateLimitWait(response: Response): Promise<number | null> {
    if (response.status !== 403 && response.status !== 429) return null;
    const retryAfter = response.headers.get("retry-after");
    const remaining = response.headers.get("x-ratelimit-remaining");
    const reset = Number(response.headers.get("x-ratelimit-reset"));
    if (retryAfter && /^\d+$/u.test(retryAfter.trim())) {
      return Number(retryAfter.trim()) * 1000;
    }
    if (remaining === "0") {
      return Number.isFinite(reset) && reset > 0
        ? reset * 1000 - this.now()
        : 60_000;
    }
    if (response.status === 429) return 60_000;
    // A secondary limit may arrive as a 403 with only a message.
    const message = await response
      .clone()
      .json()
      .then((value: unknown) => stringValue(jsonObject(value).message) ?? "")
      .catch(() => "");
    return /rate limit/iu.test(message) ? 60_000 : null;
  }
}
