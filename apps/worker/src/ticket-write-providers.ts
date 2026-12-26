import {
  ticketCommentMarkdown,
  ticketWriteMarker,
  ticketWriteMarkerLabel,
  type GitHubMergeMethod,
  type TicketSnapshot,
  type TicketStatusCategory,
  type TicketWorkStateLabels,
  type TicketWriteAction,
} from "@akp/contracts";

/**
 * Provider request mapping for governed ticket write-back. These adapters
 * use the separate write credential. They read only the fields conflict
 * detection needs (visibility, status, status category, assignee, update
 * time, pull request mergeability, head commit and requested reviewers, and
 * AKP's own marker) and build the one mutating request an intent the team
 * policy allowed (or a person approved) asks for. Nothing here interprets
 * ticket text, and no request pushes code, commits or branches.
 */

type FetchLike = typeof fetch;

export interface TicketWriteIntentInput {
  intentId: string;
  actionType: TicketWriteAction;
  /** The ticket, or for CREATE_ISSUE the target project, team or repository. */
  objectId: string;
  commentBody: string | null;
  targetCategory: "IN_PROGRESS" | "DONE" | null;
  /** Typed parameters of a requested action (title, body, reviewers). */
  parameters: Record<string, unknown>;
}

/** Whether an issue-creation target is visible and already has the issue. */
export interface CreateTargetSnapshot {
  visible: boolean;
  /** An issue carrying this intent's marker exists (an earlier attempt). */
  markerPresent: boolean;
}

export interface ProviderTicketSnapshot extends TicketSnapshot {
  /** The provider's canonical issue id (a key or identifier may be read). */
  id?: string | null;
  /** Linear team id, needed to resolve workflow states. */
  teamId?: string | null;
  /** GitHub: label names currently on the issue or pull request. */
  labels?: readonly string[];
}

/** An auxiliary provider request around the main one (GitHub labels). */
export interface ProviderRequestStep {
  purpose: "CREATE_LABEL" | "ADD_LABEL" | "REMOVE_LABEL";
  method: "POST" | "DELETE";
  url: string;
  body?: Record<string, unknown>;
}

/** The exact mutating request, recorded without the authorization header. */
export interface PlannedProviderRequest {
  method: "POST" | "PATCH" | "PUT";
  url: string;
  body: Record<string, unknown>;
  /** Status name the ticket is expected to reach (state changes only). */
  resultingStatus?: string | null;
  /** Sent before the main request (GitHub: create a missing work-state label). */
  before?: readonly ProviderRequestStep[];
  /** Sent after the main request (GitHub: remove the replaced label). */
  after?: readonly ProviderRequestStep[];
}

export interface ProviderWriteResult {
  statusCode: number;
  /** Bounded, non-secret summary of the provider response. */
  response: Record<string, unknown>;
}

export interface TicketWritePort {
  readTicket(
    objectId: string,
    marker: string | null,
    options?: { pullRequestDetails?: boolean },
  ): Promise<ProviderTicketSnapshot | null>;
  /** CREATE_ISSUE: the target's visibility and an earlier attempt's issue. */
  readCreateTarget(
    target: string,
    intentId: string,
  ): Promise<CreateTargetSnapshot>;
  /** `snapshot` is null only for CREATE_ISSUE. */
  planRequest(
    intent: TicketWriteIntentInput,
    snapshot: ProviderTicketSnapshot | null,
  ): Promise<PlannedProviderRequest>;
  send(request: PlannedProviderRequest): Promise<ProviderWriteResult>;
}

/** A provider failure with a safe code and a retry classification. */
export class TicketProviderError extends Error {
  constructor(
    readonly code: string,
    readonly retryable: boolean,
    readonly statusCode: number | null = null,
    /** The provider's own wait before a retry (rate limits), in seconds. */
    readonly retryAfterSeconds: number | null = null,
    /** Bounded, non-secret facts that let an operator fix the setting. */
    readonly detail: Record<string, unknown> | null = null,
  ) {
    super(code);
    this.name = "TicketProviderError";
  }
}

function httpError(provider: string, status: number): TicketProviderError {
  const retryable = status === 429 || status >= 500;
  return new TicketProviderError(
    `${provider}_HTTP_${status}`,
    retryable,
    status,
  );
}

function objectRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function unsupported(): TicketProviderError {
  return new TicketProviderError("TICKET_ACTION_NOT_SUPPORTED", false);
}

function issueText(intent: TicketWriteIntentInput): {
  title: string;
  body: string;
} {
  const title = stringValue(intent.parameters.title);
  const body =
    typeof intent.parameters.body === "string" ? intent.parameters.body : "";
  if (!title)
    throw new TicketProviderError("TICKET_ISSUE_TITLE_REQUIRED", false);
  return { title, body };
}

async function transport(
  fetchImpl: FetchLike,
  provider: string,
  url: string,
  init: RequestInit,
): Promise<Response> {
  try {
    return await fetchImpl(url, init);
  } catch {
    throw new TicketProviderError(`${provider}_NETWORK_ERROR`, true);
  }
}

async function jsonBody(response: Response): Promise<Record<string, unknown>> {
  if (response.status === 204) return {};
  const raw = await response.text();
  if (!raw.trim()) return {};
  try {
    return objectRecord(JSON.parse(raw));
  } catch {
    return {};
  }
}

// --- Jira Cloud ---------------------------------------------------------------

function jiraCategory(key: unknown): TicketStatusCategory {
  if (key === "indeterminate") return "IN_PROGRESS";
  if (key === "done") return "DONE";
  if (key === "new") return "NOT_STARTED";
  return "UNKNOWN";
}

const JIRA_TARGET_CATEGORY_KEY = {
  IN_PROGRESS: "indeterminate",
  DONE: "done",
} as const;

/** Atlassian Document Format for a plain-text comment, one line a paragraph. */
export function jiraCommentDocument(body: string): Record<string, unknown> {
  return {
    type: "doc",
    version: 1,
    content: body
      .split("\n")
      .map((line) =>
        line
          ? { type: "paragraph", content: [{ type: "text", text: line }] }
          : { type: "paragraph", content: [] },
      ),
  };
}

export interface JiraTicketWritePortOptions {
  baseUrl: string;
  authorizationHeader: string;
  /** Issue type of issues AKP creates (default Task). */
  issueType?: string;
  fetchImpl?: FetchLike;
}

const DEFAULT_ISSUE_TYPE = "Task";

export class JiraTicketWritePort implements TicketWritePort {
  private readonly fetchImpl: FetchLike;
  private readonly baseUrl: string;

  constructor(private readonly options: JiraTicketWritePortOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.baseUrl = options.baseUrl.replace(/\/+$/u, "");
  }

  private issueUrl(objectId: string, suffix = ""): string {
    return `${this.baseUrl}/rest/api/3/issue/${encodeURIComponent(objectId)}${suffix}`;
  }

  private async get(url: string): Promise<Response> {
    return transport(this.fetchImpl, "JIRA", url, {
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: this.options.authorizationHeader,
      },
    });
  }

  async readTicket(
    objectId: string,
    marker: string | null,
  ): Promise<ProviderTicketSnapshot | null> {
    const response = await this.get(
      this.issueUrl(objectId, "?fields=status,assignee,updated"),
    );
    if (response.status === 404) return null;
    if (!response.ok) throw httpError("JIRA", response.status);
    const issue = await jsonBody(response);
    const fields = objectRecord(issue.fields);
    const status = objectRecord(fields.status);
    let markerPresent = false;
    if (marker) {
      const comments = await this.get(
        this.issueUrl(objectId, "/comment?orderBy=-created&maxResults=100"),
      );
      if (!comments.ok) throw httpError("JIRA", comments.status);
      markerPresent = JSON.stringify(await jsonBody(comments)).includes(marker);
    }
    return {
      id: stringValue(issue.id),
      visible: true,
      updatedAt: stringValue(fields.updated),
      status: stringValue(status.name),
      statusCategory: jiraCategory(objectRecord(status.statusCategory).key),
      assigneeId: stringValue(objectRecord(fields.assignee).accountId),
      markerPresent,
    };
  }

  /**
   * The id of the configured issue type in this project. Type names differ
   * per project and site language ("Task", "Tarea"), so an unknown one is
   * reported with the names that exist instead of sent to be refused.
   */
  private async issueTypeId(project: string): Promise<string> {
    const wanted = (this.options.issueType ?? DEFAULT_ISSUE_TYPE).trim();
    const response = await this.get(
      `${this.baseUrl}/rest/api/3/issue/createmeta/${encodeURIComponent(project)}/issuetypes?maxResults=100`,
    );
    if (!response.ok) throw httpError("JIRA", response.status);
    const listed = (await jsonBody(response)).issueTypes;
    const types = (Array.isArray(listed) ? listed : [])
      .map(objectRecord)
      .filter((type) => type.subtask !== true);
    const key = (value: unknown) =>
      (stringValue(value) ?? "").normalize("NFC").toLowerCase();
    const match =
      types.find((type) => key(type.name) === key(wanted)) ??
      types.find((type) => key(type.untranslatedName) === key(wanted)) ??
      // A project made in another language only knows its own words. When
      // nobody asked for a type, its first ordinary one: not an epic.
      (wanted === DEFAULT_ISSUE_TYPE
        ? types.find((type) => type.hierarchyLevel === 0)
        : undefined);
    const id = match ? stringValue(match.id) : null;
    if (id) return id;
    throw new TicketProviderError(
      "JIRA_ISSUE_TYPE_NOT_AVAILABLE",
      false,
      null,
      null,
      {
        configuredIssueType: wanted,
        availableIssueTypes: types
          .map((type) => stringValue(type.name)?.slice(0, 60))
          .filter((name) => name !== undefined)
          .slice(0, 20),
      },
    );
  }

  async readCreateTarget(
    target: string,
    intentId: string,
  ): Promise<CreateTargetSnapshot> {
    const project = await this.get(
      `${this.baseUrl}/rest/api/3/project/${encodeURIComponent(target)}`,
    );
    if (project.status === 404 || project.status === 403) {
      return { visible: false, markerPresent: false };
    }
    if (!project.ok) throw httpError("JIRA", project.status);
    // The marker is a label: JQL matches it exactly.
    const jql = `project = "${target}" AND labels = "${ticketWriteMarkerLabel(intentId)}"`;
    const search = await this.get(
      `${this.baseUrl}/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&maxResults=1&fields=key`,
    );
    if (!search.ok) throw httpError("JIRA", search.status);
    const issues = (await jsonBody(search)).issues;
    return {
      visible: true,
      markerPresent: Array.isArray(issues) && issues.length > 0,
    };
  }

  async planRequest(
    intent: TicketWriteIntentInput,
    _snapshot: ProviderTicketSnapshot | null,
  ): Promise<PlannedProviderRequest> {
    if (intent.actionType === "CREATE_ISSUE") {
      const { title, body } = issueText(intent);
      return {
        method: "POST",
        url: `${this.baseUrl}/rest/api/3/issue`,
        body: {
          fields: {
            project: { key: intent.objectId },
            summary: title,
            description: jiraCommentDocument(body),
            issuetype: { id: await this.issueTypeId(intent.objectId) },
            labels: [ticketWriteMarkerLabel(intent.intentId)],
          },
        },
      };
    }
    if (intent.actionType === "COMMENT") {
      if (!intent.commentBody) {
        throw new TicketProviderError("TICKET_COMMENT_BODY_REQUIRED", false);
      }
      return {
        method: "POST",
        url: this.issueUrl(intent.objectId, "/comment"),
        body: { body: jiraCommentDocument(intent.commentBody) },
      };
    }
    if (intent.actionType !== "TRANSITION" && intent.actionType !== "CLOSE") {
      throw unsupported();
    }
    if (!intent.targetCategory) {
      throw new TicketProviderError("TICKET_TARGET_CATEGORY_REQUIRED", false);
    }
    const response = await this.get(
      this.issueUrl(intent.objectId, "/transitions"),
    );
    if (!response.ok) throw httpError("JIRA", response.status);
    const transitions = (await jsonBody(response)).transitions;
    const wanted = JIRA_TARGET_CATEGORY_KEY[intent.targetCategory];
    // The first available transition into the target category, in the
    // order Jira lists them for this issue's workflow.
    const transition = (Array.isArray(transitions) ? transitions : [])
      .map(objectRecord)
      .find(
        (candidate) =>
          objectRecord(objectRecord(candidate.to).statusCategory).key ===
          wanted,
      );
    const transitionId = stringValue(transition?.id);
    if (!transition || !transitionId) {
      throw new TicketProviderError("JIRA_NO_TRANSITION_FOR_CATEGORY", false);
    }
    return {
      method: "POST",
      url: this.issueUrl(intent.objectId, "/transitions"),
      body: { transition: { id: transitionId } },
      resultingStatus: stringValue(objectRecord(transition.to).name),
    };
  }

  async send(request: PlannedProviderRequest): Promise<ProviderWriteResult> {
    const response = await transport(this.fetchImpl, "JIRA", request.url, {
      method: request.method,
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        authorization: this.options.authorizationHeader,
      },
      body: JSON.stringify(request.body),
    });
    if (!response.ok) throw httpError("JIRA", response.status);
    const body = await jsonBody(response);
    if (request.url.endsWith("/rest/api/3/issue")) {
      return {
        statusCode: response.status,
        response: { createdObjectId: stringValue(body.key) },
      };
    }
    return {
      statusCode: response.status,
      response: {
        ...(stringValue(body.id) ? { commentId: stringValue(body.id) } : {}),
        ...(request.resultingStatus
          ? { resultingStatus: request.resultingStatus }
          : {}),
      },
    };
  }
}

// --- Linear -------------------------------------------------------------------

function linearCategory(type: unknown): TicketStatusCategory {
  if (type === "started") return "IN_PROGRESS";
  if (type === "completed" || type === "canceled") return "DONE";
  if (type === "unstarted" || type === "backlog" || type === "triage") {
    return "NOT_STARTED";
  }
  return "UNKNOWN";
}

const LINEAR_TARGET_STATE_TYPE = {
  IN_PROGRESS: "started",
  DONE: "completed",
} as const;

const LINEAR_ISSUE_UPDATE = `mutation TicketWriteIssueUpdate($id:String!,$input:IssueUpdateInput!){
  issueUpdate(id:$id,input:$input){success issue{id state{id name type}}}
}`;
const LINEAR_COMMENT_CREATE = `mutation TicketWriteCommentCreate($input:CommentCreateInput!){
  commentCreate(input:$input){success comment{id}}
}`;
const LINEAR_ISSUE_CREATE = `mutation TicketWriteIssueCreate($input:IssueCreateInput!){
  issueCreate(input:$input){success issue{id identifier}}
}`;

export interface LinearTicketWritePortOptions {
  authorizationHeader: string;
  endpoint?: string;
  fetchImpl?: FetchLike;
}

export class LinearTicketWritePort implements TicketWritePort {
  private readonly fetchImpl: FetchLike;
  private readonly endpoint: string;

  constructor(private readonly options: LinearTicketWritePortOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.endpoint = options.endpoint ?? "https://api.linear.app/graphql";
  }

  private async post(
    body: Record<string, unknown>,
  ): Promise<{ status: number; data: Record<string, unknown> }> {
    const response = await transport(this.fetchImpl, "LINEAR", this.endpoint, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        authorization: this.options.authorizationHeader,
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw httpError("LINEAR", response.status);
    const payload = await jsonBody(response);
    if (Array.isArray(payload.errors) && payload.errors.length > 0) {
      const first = objectRecord(payload.errors[0]);
      const code = stringValue(objectRecord(first.extensions).code);
      const rateLimited = code === "RATELIMITED";
      throw new TicketProviderError(
        rateLimited ? "LINEAR_RATELIMITED" : "LINEAR_GRAPHQL_ERROR",
        rateLimited,
        response.status,
      );
    }
    return { status: response.status, data: objectRecord(payload.data) };
  }

  async readTicket(
    objectId: string,
    marker: string | null,
  ): Promise<ProviderTicketSnapshot | null> {
    const query = `query TicketWriteRead($id:String!){
      issue(id:$id){
        id updatedAt trashed archivedAt
        state{id name type}
        assignee{id}
        team{id}
        ${marker ? "comments(first:100){nodes{body}}" : ""}
      }
    }`;
    const { data } = await this.post({ query, variables: { id: objectId } });
    const issue = objectRecord(data.issue);
    if (!data.issue || issue.trashed === true || stringValue(issue.archivedAt))
      return null;
    const state = objectRecord(issue.state);
    const comments = objectRecord(issue.comments).nodes;
    const markerPresent = Boolean(
      marker &&
      Array.isArray(comments) &&
      comments.some((comment) =>
        String(objectRecord(comment).body ?? "").includes(marker),
      ),
    );
    return {
      id: stringValue(issue.id),
      visible: true,
      updatedAt: stringValue(issue.updatedAt),
      status: stringValue(state.name),
      statusCategory: linearCategory(state.type),
      assigneeId: stringValue(objectRecord(issue.assignee).id),
      markerPresent,
      teamId: stringValue(objectRecord(issue.team).id),
    };
  }

  /**
   * A target is a team key ("WOR") or id. Linear looks a team up by either,
   * but its issue filters accept only the id.
   */
  private async teamId(target: string): Promise<string | null> {
    const { data } = await this.post({
      query: `query TicketWriteTeam($team:String!){team(id:$team){id}}`,
      variables: { team: target },
    });
    return stringValue(objectRecord(data.team).id);
  }

  async readCreateTarget(
    target: string,
    intentId: string,
  ): Promise<CreateTargetSnapshot> {
    const teamId = await this.teamId(target);
    if (!teamId) return { visible: false, markerPresent: false };
    const { data } = await this.post({
      query: `query TicketWriteCreateTarget($teamId:ID!,$marker:String!){
        issues(first:1,filter:{team:{id:{eq:$teamId}},description:{contains:$marker}}){nodes{id}}
      }`,
      variables: { teamId, marker: ticketWriteMarker(intentId) },
    });
    const nodes = objectRecord(data.issues).nodes;
    return {
      visible: true,
      markerPresent: Array.isArray(nodes) && nodes.length > 0,
    };
  }

  async planRequest(
    intent: TicketWriteIntentInput,
    snapshot: ProviderTicketSnapshot | null,
  ): Promise<PlannedProviderRequest> {
    if (intent.actionType === "CREATE_ISSUE") {
      const { title, body } = issueText(intent);
      const teamId = await this.teamId(intent.objectId);
      if (!teamId) throw new TicketProviderError("LINEAR_TEAM_UNKNOWN", false);
      return {
        method: "POST",
        url: this.endpoint,
        body: {
          query: LINEAR_ISSUE_CREATE,
          variables: {
            input: {
              teamId,
              title,
              description: ticketCommentMarkdown(body),
            },
          },
        },
      };
    }
    if (intent.actionType === "COMMENT") {
      if (!intent.commentBody) {
        throw new TicketProviderError("TICKET_COMMENT_BODY_REQUIRED", false);
      }
      return {
        method: "POST",
        url: this.endpoint,
        body: {
          query: LINEAR_COMMENT_CREATE,
          variables: {
            input: {
              issueId: intent.objectId,
              body: ticketCommentMarkdown(intent.commentBody),
            },
          },
        },
      };
    }
    if (intent.actionType !== "TRANSITION" && intent.actionType !== "CLOSE") {
      throw unsupported();
    }
    if (!intent.targetCategory) {
      throw new TicketProviderError("TICKET_TARGET_CATEGORY_REQUIRED", false);
    }
    if (!snapshot?.teamId) {
      throw new TicketProviderError("LINEAR_TEAM_UNKNOWN", false);
    }
    const { data } = await this.post({
      query: `query TicketWriteStates($id:String!){
        team(id:$id){states(first:100){nodes{id name type position}}}
      }`,
      variables: { id: snapshot.teamId },
    });
    const nodes = objectRecord(objectRecord(data.team).states).nodes;
    const wanted = LINEAR_TARGET_STATE_TYPE[intent.targetCategory];
    // The team's first workflow state of the target type, by position.
    const state = (Array.isArray(nodes) ? nodes : [])
      .map(objectRecord)
      .filter((candidate) => candidate.type === wanted)
      .sort(
        (left, right) =>
          Number(left.position ?? 0) - Number(right.position ?? 0),
      )[0];
    const stateId = stringValue(state?.id);
    if (!state || !stateId) {
      throw new TicketProviderError("LINEAR_NO_STATE_FOR_CATEGORY", false);
    }
    return {
      method: "POST",
      url: this.endpoint,
      body: {
        query: LINEAR_ISSUE_UPDATE,
        variables: { id: intent.objectId, input: { stateId } },
      },
      resultingStatus: stringValue(state.name),
    };
  }

  async send(request: PlannedProviderRequest): Promise<ProviderWriteResult> {
    const { status, data } = await this.post(request.body);
    if (data.issueCreate) {
      const created = objectRecord(data.issueCreate);
      if (created.success !== true) {
        throw new TicketProviderError(
          "LINEAR_MUTATION_REJECTED",
          false,
          status,
        );
      }
      return {
        statusCode: status,
        response: {
          createdObjectId: stringValue(objectRecord(created.issue).id),
          createdIssueKey: stringValue(objectRecord(created.issue).identifier),
        },
      };
    }
    const update = objectRecord(data.issueUpdate);
    const comment = objectRecord(data.commentCreate);
    const result = data.issueUpdate ? update : comment;
    if (result.success !== true) {
      throw new TicketProviderError("LINEAR_MUTATION_REJECTED", false, status);
    }
    const resultingStatus = stringValue(
      objectRecord(objectRecord(update.issue).state).name,
    );
    const commentId = stringValue(objectRecord(comment.comment).id);
    return {
      statusCode: status,
      response: {
        ...(commentId ? { commentId } : {}),
        ...((resultingStatus ?? request.resultingStatus)
          ? { resultingStatus: resultingStatus ?? request.resultingStatus }
          : {}),
      },
    };
  }
}

// --- GitHub -------------------------------------------------------------------

/** The only GitHub endpoint the write adapter talks to. */
const GITHUB_API = "https://api.github.com";
const GITHUB_OBJECT_ID = /^([^#\s/]+)\/([^#\s/]+)#([1-9][0-9]{0,9})$/u;
const GITHUB_REPOSITORY = /^([^#\s/]+)\/([^#\s/]+)$/u;
/** Comment pages read when looking for AKP's marker (100 comments a page). */
const GITHUB_MARKER_PAGES = 10;

/**
 * Escaped Markdown for a GitHub comment. Beyond the shared escaping, @mentions
 * and issue references become code spans, so text from a handoff can neither
 * notify people or teams nor add cross-reference events to other issues.
 */
export function gitHubCommentMarkdown(body: string): string {
  return ticketCommentMarkdown(body)
    .replace(
      /(?<![\w`@])@([A-Za-z0-9][A-Za-z0-9-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)?)/gu,
      "`@$1`",
    )
    .replace(
      /(?<![\w`])((?:[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+)?)\\#([0-9]+)/gu,
      (_match, repository: string, number: string) =>
        `\`${repository}#${number}\``,
    );
}

/**
 * Status category of a GitHub issue or pull request: closed or merged is
 * done; an open pull request carrying AKP's completed label is done as well
 * (AKP's verified completion of a pull request is that label). Otherwise an
 * open one is in progress only while it carries AKP's in-progress label, or
 * not started.
 */
export function gitHubStatusCategory(
  status: string | null,
  labels: readonly string[],
  workStateLabels: TicketWorkStateLabels,
  pullRequest = false,
): TicketStatusCategory {
  if (status === "closed" || status === "merged") return "DONE";
  if (status !== "open") return "UNKNOWN";
  const has = (name: string): boolean =>
    labels.some((label) => label.toLowerCase() === name.toLowerCase());
  if (pullRequest && has(workStateLabels.completed)) return "DONE";
  return has(workStateLabels.inProgress) ? "IN_PROGRESS" : "NOT_STARTED";
}

export interface GitHubTicketWritePortOptions {
  authorizationHeader: string;
  /** The connector's configured `owner/repo` names (lowercase). */
  repositories: readonly string[];
  labels: TicketWorkStateLabels;
  /** Merge method of MERGE_PULL_REQUEST (connector setting; default merge). */
  mergeMethod?: GitHubMergeMethod;
  fetchImpl?: FetchLike;
  now?: () => number;
}

/**
 * GitHub issues and pull requests over REST v3 with the write credential.
 * Claim: add the in-progress label (creating it in the repository when
 * missing and the token may) and drop the completed label. Handoff: an issue
 * comment (the same endpoint serves pull requests). Completion: close an
 * issue as completed and swap its in-progress label for the completed one; a
 * pull request only gets the completed label. Requested actions: create an
 * issue, request reviewers, merge a pull request (only when GitHub reports
 * it mergeable, pinned to the head commit read just before, never forced)
 * or close one. No request touches code, commits or branches directly.
 */
export class GitHubTicketWritePort implements TicketWritePort {
  private readonly fetchImpl: FetchLike;
  private readonly repositories: Set<string>;
  private readonly now: () => number;

  constructor(private readonly options: GitHubTicketWritePortOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
    this.repositories = new Set(
      options.repositories.map((repository) => repository.toLowerCase()),
    );
  }

  private configured(repository: string): string {
    const normalized = repository.toLowerCase();
    if (!this.repositories.has(normalized)) {
      throw new TicketProviderError("GITHUB_REPOSITORY_NOT_CONFIGURED", false);
    }
    return normalized;
  }

  /** `owner/repo#n` of a configured repository, or a non-retryable error. */
  private target(objectId: string): { repository: string; number: number } {
    const match = GITHUB_OBJECT_ID.exec(objectId.trim());
    if (!match)
      throw new TicketProviderError("GITHUB_OBJECT_ID_INVALID", false);
    return {
      repository: this.configured(`${match[1]}/${match[2]}`),
      number: Number(match[3]),
    };
  }

  private repository(target: string): string {
    const match = GITHUB_REPOSITORY.exec(target.trim());
    if (!match)
      throw new TicketProviderError("GITHUB_REPOSITORY_INVALID", false);
    return this.configured(`${match[1]}/${match[2]}`);
  }

  private issuePath(objectId: string, suffix = ""): string {
    const { repository, number } = this.target(objectId);
    return `/repos/${repository}/issues/${number}${suffix}`;
  }

  private pullPath(objectId: string, suffix = ""): string {
    const { repository, number } = this.target(objectId);
    return `/repos/${repository}/pulls/${number}${suffix}`;
  }

  private async call(
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    url: string,
    body?: Record<string, unknown>,
  ): Promise<Response> {
    if (!url.startsWith(`${GITHUB_API}/repos/`)) {
      throw new TicketProviderError("GITHUB_ENDPOINT_NOT_ALLOWED", false);
    }
    const response = await transport(this.fetchImpl, "GITHUB", url, {
      method,
      redirect: "manual",
      headers: {
        accept: "application/vnd.github+json",
        authorization: this.options.authorizationHeader,
        "user-agent": "akp-ticket-write-back",
        "x-github-api-version": "2022-11-28",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const waitSeconds = await this.rateLimitWaitSeconds(response);
    if (waitSeconds !== null) {
      throw new TicketProviderError(
        "GITHUB_RATE_LIMITED",
        true,
        response.status,
        waitSeconds,
      );
    }
    return response;
  }

  /** Seconds to wait when the response is a rate limit, else null. */
  private async rateLimitWaitSeconds(
    response: Response,
  ): Promise<number | null> {
    if (response.status !== 403 && response.status !== 429) return null;
    const retryAfter = response.headers.get("retry-after")?.trim();
    if (retryAfter && /^\d+$/u.test(retryAfter)) return Number(retryAfter);
    if (response.headers.get("x-ratelimit-remaining") === "0") {
      const reset = Number(response.headers.get("x-ratelimit-reset"));
      return Number.isFinite(reset) && reset > 0
        ? Math.max(1, Math.ceil(reset - this.now() / 1000))
        : 60;
    }
    if (response.status === 429) return 60;
    // A secondary limit may arrive as a 403 with only a message.
    const message = await response
      .clone()
      .text()
      .catch(() => "");
    return /rate limit/iu.test(message) ? 60 : null;
  }

  async readTicket(
    objectId: string,
    marker: string | null,
    options: { pullRequestDetails?: boolean } = {},
  ): Promise<ProviderTicketSnapshot | null> {
    const response = await this.call(
      "GET",
      `${GITHUB_API}${this.issuePath(objectId)}`,
    );
    // Not found, no access, deleted (410) or moved (3xx): not visible.
    if (
      response.status === 404 ||
      response.status === 403 ||
      response.status === 410 ||
      (response.status >= 300 && response.status < 400)
    ) {
      return null;
    }
    if (!response.ok) throw httpError("GITHUB", response.status);
    const issue = await jsonBody(response);
    const pullRequestLink =
      issue.pull_request && typeof issue.pull_request === "object"
        ? objectRecord(issue.pull_request)
        : null;
    const isPullRequest = Boolean(pullRequestLink);
    const state = stringValue(issue.state);
    const status =
      pullRequestLink && stringValue(pullRequestLink.merged_at)
        ? "merged"
        : state;
    const labels = (Array.isArray(issue.labels) ? issue.labels : [])
      .map((label) =>
        typeof label === "string"
          ? label
          : stringValue(objectRecord(label).name),
      )
      .filter((label): label is string => Boolean(label));
    const assignees = (Array.isArray(issue.assignees) ? issue.assignees : [])
      .map((assignee) => {
        const id = objectRecord(assignee).id;
        return typeof id === "number" ? String(id) : stringValue(id);
      })
      .filter((id): id is string => Boolean(id))
      .sort();
    let markerPresent = false;
    if (marker) markerPresent = await this.markerPresent(objectId, marker);
    const statusCategory = gitHubStatusCategory(
      status,
      labels,
      this.options.labels,
      isPullRequest,
    );
    return {
      id: objectId,
      visible: true,
      updatedAt: stringValue(issue.updated_at),
      status,
      statusCategory,
      assigneeId: assignees.length ? assignees.join(",") : null,
      markerPresent,
      isPullRequest,
      ...(statusCategory === "DONE" && status === "open"
        ? { doneByWorkStateLabel: true }
        : {}),
      labels,
      ...(isPullRequest && options.pullRequestDetails
        ? { pullRequest: await this.pullRequestDetails(objectId) }
        : {}),
    };
  }

  private async pullRequestDetails(
    objectId: string,
  ): Promise<NonNullable<TicketSnapshot["pullRequest"]>> {
    const response = await this.call(
      "GET",
      `${GITHUB_API}${this.pullPath(objectId)}`,
    );
    if (!response.ok) throw httpError("GITHUB", response.status);
    const pull = await jsonBody(response);
    const reviewers = (
      Array.isArray(pull.requested_reviewers) ? pull.requested_reviewers : []
    )
      .map((reviewer) => stringValue(objectRecord(reviewer).login))
      .filter((login): login is string => Boolean(login))
      .map((login) => login.toLowerCase());
    return {
      draft: pull.draft === true,
      merged: pull.merged === true,
      mergeable: typeof pull.mergeable === "boolean" ? pull.mergeable : null,
      mergeableState: stringValue(pull.mergeable_state),
      headSha: stringValue(objectRecord(pull.head).sha),
      requestedReviewers: reviewers,
    };
  }

  async readCreateTarget(
    target: string,
    intentId: string,
  ): Promise<CreateTargetSnapshot> {
    const repository = this.repository(target);
    // The newest issues of the repository: an earlier attempt of this
    // intent created its issue moments before a retry.
    const response = await this.call(
      "GET",
      `${GITHUB_API}/repos/${repository}/issues?state=all&sort=created&direction=desc&per_page=100`,
    );
    if (
      response.status === 404 ||
      response.status === 403 ||
      response.status === 410 ||
      (response.status >= 300 && response.status < 400)
    ) {
      return { visible: false, markerPresent: false };
    }
    if (!response.ok) throw httpError("GITHUB", response.status);
    const raw = await response.text();
    return {
      visible: true,
      markerPresent: raw.includes(ticketWriteMarker(intentId)),
    };
  }

  private async markerPresent(
    objectId: string,
    marker: string,
  ): Promise<boolean> {
    for (let page = 1; page <= GITHUB_MARKER_PAGES; page += 1) {
      const response = await this.call(
        "GET",
        `${GITHUB_API}${this.issuePath(objectId, `/comments?per_page=100&page=${page}`)}`,
      );
      if (!response.ok) throw httpError("GITHUB", response.status);
      const raw = await response.text();
      if (raw.includes(marker)) return true;
      const link = response.headers.get("link");
      if (!link || !/<[^>]+>\s*;\s*rel="next"/u.test(link)) return false;
    }
    // More comments than AKP reads: assume nothing rather than post twice.
    throw new TicketProviderError("GITHUB_COMMENT_HISTORY_TOO_LONG", false);
  }

  /** A request creating the label when the repository does not have it. */
  private async ensureLabel(
    repository: string,
    name: string,
    description: string,
  ): Promise<ProviderRequestStep[]> {
    const response = await this.call(
      "GET",
      `${GITHUB_API}/repos/${repository}/labels/${encodeURIComponent(name)}`,
    );
    if (response.ok) return [];
    if (response.status !== 404) throw httpError("GITHUB", response.status);
    return [
      {
        purpose: "CREATE_LABEL",
        method: "POST",
        url: `${GITHUB_API}/repos/${repository}/labels`,
        body: { name, color: "5319e7", description },
      },
    ];
  }

  private removeLabelStep(
    objectId: string,
    snapshot: ProviderTicketSnapshot,
    remove: string,
  ): ProviderRequestStep[] {
    const present = (snapshot.labels ?? []).some(
      (label) => label.toLowerCase() === remove.toLowerCase(),
    );
    return present
      ? [
          {
            purpose: "REMOVE_LABEL",
            method: "DELETE",
            url: `${GITHUB_API}${this.issuePath(objectId, `/labels/${encodeURIComponent(remove)}`)}`,
          },
        ]
      : [];
  }

  private async labelRequest(
    objectId: string,
    snapshot: ProviderTicketSnapshot,
    add: string,
    remove: string,
  ): Promise<PlannedProviderRequest> {
    const { repository } = this.target(objectId);
    return {
      method: "POST",
      url: `${GITHUB_API}${this.issuePath(objectId, "/labels")}`,
      body: { labels: [add] },
      before: await this.ensureLabel(
        repository,
        add,
        "AKP work state (set by AKP coordination)",
      ),
      after: this.removeLabelStep(objectId, snapshot, remove),
    };
  }

  async planRequest(
    intent: TicketWriteIntentInput,
    snapshot: ProviderTicketSnapshot | null,
  ): Promise<PlannedProviderRequest> {
    const { inProgress, completed } = this.options.labels;
    if (intent.actionType === "CREATE_ISSUE") {
      const repository = this.repository(intent.objectId);
      const { title, body } = issueText(intent);
      return {
        method: "POST",
        url: `${GITHUB_API}/repos/${repository}/issues`,
        body: { title, body: gitHubCommentMarkdown(body) },
      };
    }
    if (!snapshot) throw new TicketProviderError("TICKET_NOT_VISIBLE", false);
    if (intent.actionType === "COMMENT") {
      if (!intent.commentBody) {
        throw new TicketProviderError("TICKET_COMMENT_BODY_REQUIRED", false);
      }
      return {
        method: "POST",
        url: `${GITHUB_API}${this.issuePath(intent.objectId, "/comments")}`,
        body: { body: gitHubCommentMarkdown(intent.commentBody) },
      };
    }
    if (intent.actionType === "TRANSITION") {
      return this.labelRequest(
        intent.objectId,
        snapshot,
        inProgress,
        completed,
      );
    }
    if (intent.actionType === "REQUEST_REVIEWERS") {
      const already = new Set(snapshot.pullRequest?.requestedReviewers ?? []);
      const reviewers = (
        Array.isArray(intent.parameters.reviewers)
          ? intent.parameters.reviewers
          : []
      )
        .filter((login): login is string => typeof login === "string")
        .filter((login) => !already.has(login.toLowerCase()));
      if (!reviewers.length) {
        throw new TicketProviderError("TICKET_REVIEWERS_REQUIRED", false);
      }
      return {
        method: "POST",
        url: `${GITHUB_API}${this.pullPath(intent.objectId, "/requested_reviewers")}`,
        body: { reviewers },
      };
    }
    if (intent.actionType === "MERGE_PULL_REQUEST") {
      const headSha = snapshot.pullRequest?.headSha;
      if (!headSha) {
        throw new TicketProviderError("GITHUB_HEAD_SHA_UNKNOWN", false);
      }
      // Pinned to the head commit just checked: GitHub refuses the merge
      // (409) if a commit was pushed since. Never an admin override.
      return {
        method: "PUT",
        url: `${GITHUB_API}${this.pullPath(intent.objectId, "/merge")}`,
        body: {
          merge_method: this.options.mergeMethod ?? "merge",
          sha: headSha,
        },
        resultingStatus: "merged",
      };
    }
    if (intent.actionType === "CLOSE_PULL_REQUEST") {
      return {
        method: "PATCH",
        url: `${GITHUB_API}${this.pullPath(intent.objectId)}`,
        body: { state: "closed" },
        resultingStatus: "closed",
      };
    }
    // CLOSE. A verified completion of a pull request only replaces the
    // in-progress label with the completed one; closing or merging a pull
    // request are separate, requested actions.
    if (snapshot.isPullRequest) {
      return this.labelRequest(
        intent.objectId,
        snapshot,
        completed,
        inProgress,
      );
    }
    // An issue is closed as completed and its work-state label swapped, as
    // a pull request's is.
    const { repository } = this.target(intent.objectId);
    return {
      method: "PATCH",
      url: `${GITHUB_API}${this.issuePath(intent.objectId)}`,
      body: { state: "closed", state_reason: "completed" },
      resultingStatus: "closed",
      before: await this.ensureLabel(
        repository,
        completed,
        "AKP work state (set by AKP coordination)",
      ),
      after: [
        {
          purpose: "ADD_LABEL",
          method: "POST",
          url: `${GITHUB_API}${this.issuePath(intent.objectId, "/labels")}`,
          body: { labels: [completed] },
        },
        ...this.removeLabelStep(intent.objectId, snapshot, inProgress),
      ],
    };
  }

  async send(request: PlannedProviderRequest): Promise<ProviderWriteResult> {
    for (const step of request.before ?? []) {
      const response = await this.call(step.method, step.url, step.body);
      // 422: the label exists already (created concurrently).
      if (response.ok || response.status === 422) continue;
      if (response.status === 403 || response.status === 404) {
        throw new TicketProviderError(
          "GITHUB_LABEL_CREATE_FORBIDDEN",
          false,
          response.status,
        );
      }
      throw httpError("GITHUB", response.status);
    }
    const response = await this.call(request.method, request.url, request.body);
    if (!response.ok) {
      if (request.url.endsWith("/merge")) {
        // 405: GitHub refuses the merge (not mergeable, checks or reviews
        // missing); 409: the head moved since AKP checked it.
        if (response.status === 405) {
          throw new TicketProviderError(
            "GITHUB_PULL_REQUEST_NOT_MERGEABLE",
            false,
            405,
          );
        }
        if (response.status === 409) {
          throw new TicketProviderError("GITHUB_HEAD_MOVED", false, 409);
        }
      }
      throw httpError("GITHUB", response.status);
    }
    const body = await jsonBody(response);
    let labelAddFailed = false;
    let labelRemovalFailed = false;
    for (const step of request.after ?? []) {
      // The main write succeeded; a label that is already gone (404) is
      // fine and another failure is recorded, not retried.
      const status = await this.call(step.method, step.url, step.body).then(
        (result) => (result.ok ? null : result.status),
        () => 0,
      );
      if (status === null) continue;
      if (step.purpose === "ADD_LABEL") labelAddFailed = true;
      else if (status !== 404) labelRemovalFailed = true;
    }
    const id =
      typeof body.id === "number" ? String(body.id) : stringValue(body.id);
    const labels = Array.isArray(request.body.labels)
      ? request.body.labels
      : null;
    const createdIssue =
      request.method === "POST" &&
      /\/repos\/[^/]+\/[^/]+\/issues$/u.test(request.url);
    const repository = /\/repos\/([^/]+\/[^/]+)\//u.exec(request.url)?.[1];
    return {
      statusCode: response.status,
      response: {
        ...(id && request.url.endsWith("/comments") ? { commentId: id } : {}),
        ...(createdIssue && typeof body.number === "number" && repository
          ? { createdObjectId: `${repository}#${body.number}` }
          : {}),
        ...(request.url.endsWith("/requested_reviewers")
          ? { reviewersRequested: request.body.reviewers }
          : {}),
        ...(request.url.endsWith("/merge")
          ? {
              merged: body.merged === true,
              ...(stringValue(body.sha)
                ? { mergeCommitSha: stringValue(body.sha) }
                : {}),
            }
          : {}),
        ...(labels ? { labelsAdded: labels } : {}),
        ...(request.before?.length ? { labelCreated: true } : {}),
        ...(labelAddFailed ? { labelAddFailed: true } : {}),
        ...(labelRemovalFailed ? { labelRemovalFailed: true } : {}),
        ...(request.resultingStatus
          ? { resultingStatus: request.resultingStatus }
          : {}),
      },
    };
  }
}
