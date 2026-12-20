import {
  ticketCommentMarkdown,
  type TicketSnapshot,
  type TicketStatusCategory,
  type TicketWriteAction,
} from "@akp/contracts";

/**
 * Provider request mapping for governed ticket write-back. These adapters
 * use the separate write credential. They read only the fields conflict
 * detection needs (visibility, status, status category, assignee, update
 * time and AKP's own comment marker) and build the one mutating request an
 * approved intent allows. Nothing here interprets ticket text.
 */

type FetchLike = typeof fetch;

export interface TicketWriteIntentInput {
  actionType: TicketWriteAction;
  objectId: string;
  commentBody: string | null;
  targetCategory: "IN_PROGRESS" | "DONE" | null;
}

export interface ProviderTicketSnapshot extends TicketSnapshot {
  /** The provider's canonical issue id (a key or identifier may be read). */
  id?: string | null;
  /** Linear team id, needed to resolve workflow states. */
  teamId?: string | null;
}

/** The exact mutating request, recorded without the authorization header. */
export interface PlannedProviderRequest {
  method: "POST";
  url: string;
  body: Record<string, unknown>;
  /** Status name the ticket is expected to reach (state changes only). */
  resultingStatus?: string | null;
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
  ): Promise<ProviderTicketSnapshot | null>;
  planRequest(
    intent: TicketWriteIntentInput,
    snapshot: ProviderTicketSnapshot,
  ): Promise<PlannedProviderRequest>;
  send(request: PlannedProviderRequest): Promise<ProviderWriteResult>;
}

/** A provider failure with a safe code and a retry classification. */
export class TicketProviderError extends Error {
  constructor(
    readonly code: string,
    readonly retryable: boolean,
    readonly statusCode: number | null = null,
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
  fetchImpl?: FetchLike;
}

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

  async planRequest(
    intent: TicketWriteIntentInput,
    _snapshot: ProviderTicketSnapshot,
  ): Promise<PlannedProviderRequest> {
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

  async planRequest(
    intent: TicketWriteIntentInput,
    snapshot: ProviderTicketSnapshot,
  ): Promise<PlannedProviderRequest> {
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
    if (!intent.targetCategory) {
      throw new TicketProviderError("TICKET_TARGET_CATEGORY_REQUIRED", false);
    }
    if (!snapshot.teamId) {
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
