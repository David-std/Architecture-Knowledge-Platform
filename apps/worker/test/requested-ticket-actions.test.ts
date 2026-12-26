import { describe, expect, it } from "vitest";
import {
  DEFAULT_GITHUB_WORK_STATE_LABELS,
  type TicketWriteAction,
} from "@akp/contracts";
import {
  GitHubTicketWritePort,
  JiraTicketWritePort,
  LinearTicketWritePort,
} from "../src/ticket-write-providers.js";
import { FakeGitHub } from "./fake-github-issues.js";

const AUTH = "Bearer write-token";
const REPO = "acme/sandbox";
const API = "https://api.github.com";
const JIRA = "https://example.atlassian.net";

function intent(
  actionType: TicketWriteAction,
  objectId: string,
  parameters: Record<string, unknown> = {},
) {
  return {
    intentId: "intent-1",
    actionType,
    objectId,
    commentBody: null,
    targetCategory: null,
    parameters,
  };
}

function github(fake: FakeGitHub) {
  return new GitHubTicketWritePort({
    authorizationHeader: AUTH,
    repositories: [REPO],
    labels: DEFAULT_GITHUB_WORK_STATE_LABELS,
    mergeMethod: "squash",
    fetchImpl: fake.fetchImpl,
  });
}

function respondWith(
  respond: (
    url: string,
    body: Record<string, unknown>,
  ) => { status: number; body?: unknown },
): typeof fetch {
  return (async (input: string | URL, init?: RequestInit) => {
    const result = respond(
      decodeURIComponent(String(input)),
      init?.body ? JSON.parse(String(init.body)) : {},
    );
    return new Response(
      result.body === undefined ? null : JSON.stringify(result.body),
      { status: result.status },
    );
  }) as typeof fetch;
}

describe("GitHub requested actions", () => {
  const head = "c".repeat(40);

  it("creates an issue in a configured repository and finds it on a retry", async () => {
    const fake = new FakeGitHub(AUTH);
    fake.addRepository(REPO);
    const port = github(fake);
    expect(await port.readCreateTarget(REPO, "intent-1")).toEqual({
      visible: true,
      markerPresent: false,
    });
    const request = await port.planRequest(
      intent("CREATE_ISSUE", REPO, {
        title: "Add metrics",
        body: "cc @octo-org/admins\nRef: akp-intent:intent-1",
      }),
      null,
    );
    expect(request).toEqual({
      method: "POST",
      url: `${API}/repos/${REPO}/issues`,
      body: {
        title: "Add metrics",
        body: "cc `@octo-org/admins`\nRef: akp-intent:intent-1",
      },
    });
    const sent = await port.send(request);
    expect(sent.statusCode).toBe(201);
    expect(sent.response.createdObjectId).toMatch(/^acme\/sandbox#\d+$/u);
    expect((await port.readCreateTarget(REPO, "intent-1")).markerPresent).toBe(
      true,
    );
    await expect(
      port.readCreateTarget("other/repo", "intent-1"),
    ).rejects.toMatchObject({ code: "GITHUB_REPOSITORY_NOT_CONFIGURED" });
  });

  it("requests only reviewers not already requested", async () => {
    const fake = new FakeGitHub(AUTH);
    const pr = fake.add(REPO, {
      number: 20,
      pullRequest: true,
      requestedReviewers: ["octocat"],
    });
    const port = github(fake);
    const snapshot = await port.readTicket(`${REPO}#20`, null, {
      pullRequestDetails: true,
    });
    const request = await port.planRequest(
      intent("REQUEST_REVIEWERS", `${REPO}#20`, {
        reviewers: ["octocat", "hubot"],
      }),
      snapshot,
    );
    expect(request).toEqual({
      method: "POST",
      url: `${API}/repos/${REPO}/pulls/20/requested_reviewers`,
      body: { reviewers: ["hubot"] },
    });
    expect((await port.send(request)).response).toEqual({
      reviewersRequested: ["hubot"],
    });
    expect(pr.requestedReviewers).toEqual(["octocat", "hubot"]);
  });

  it("merges with the configured method, pinned to the head it checked, never forced", async () => {
    const fake = new FakeGitHub(AUTH);
    const pr = fake.add(REPO, {
      number: 21,
      pullRequest: true,
      headSha: head,
    });
    const port = github(fake);
    const snapshot = await port.readTicket(`${REPO}#21`, null, {
      pullRequestDetails: true,
    });
    const request = await port.planRequest(
      intent("MERGE_PULL_REQUEST", `${REPO}#21`),
      snapshot,
    );
    expect(request).toEqual({
      method: "PUT",
      url: `${API}/repos/${REPO}/pulls/21/merge`,
      body: { merge_method: "squash", sha: head },
      resultingStatus: "merged",
    });
    // A commit pushed after the check: GitHub refuses and AKP stops.
    pr.headSha = "d".repeat(40);
    await expect(port.send(request)).rejects.toMatchObject({
      code: "GITHUB_HEAD_MOVED",
      retryable: false,
    });
    pr.headSha = head;
    pr.mergeableState = "blocked";
    await expect(port.send(request)).rejects.toMatchObject({
      code: "GITHUB_PULL_REQUEST_NOT_MERGEABLE",
      retryable: false,
    });
    expect(pr.merged).toBe(false);
    pr.mergeableState = "clean";
    expect((await port.send(request)).response).toMatchObject({
      merged: true,
      resultingStatus: "merged",
    });
    expect(pr).toMatchObject({ merged: true, mergeMethod: "squash" });
  });

  it("closes a pull request without merging it", async () => {
    const fake = new FakeGitHub(AUTH);
    const pr = fake.add(REPO, { number: 22, pullRequest: true });
    const port = github(fake);
    const request = await port.planRequest(
      intent("CLOSE_PULL_REQUEST", `${REPO}#22`),
      await port.readTicket(`${REPO}#22`, null),
    );
    expect(request).toEqual({
      method: "PATCH",
      url: `${API}/repos/${REPO}/pulls/22`,
      body: { state: "closed" },
      resultingStatus: "closed",
    });
    await port.send(request);
    expect(pr).toMatchObject({ state: "closed", merged: false });
  });
});

describe("creating an issue on Jira and Linear", () => {
  const parameters = {
    title: "Add metrics",
    body: "Line *one*\nRef: akp-intent:intent-1",
  };

  it("creates a Jira issue and finds an earlier attempt by its label", async () => {
    let existing = false;
    let searched = "";
    const port = new JiraTicketWritePort({
      baseUrl: JIRA,
      authorizationHeader: "Basic secret",
      issueType: "Bug",
      fetchImpl: respondWith((url) => {
        if (url.includes("/createmeta/KAN/issuetypes"))
          return {
            status: 200,
            body: {
              issueTypes: [
                { id: "7", name: "Bug", subtask: true },
                { id: "8", name: "Error", untranslatedName: "Bug" },
              ],
            },
          };
        if (url.includes("/project/"))
          return url.endsWith("/KAN")
            ? { status: 200, body: {} }
            : { status: 404 };
        if (url.includes("/search/jql")) {
          searched = url;
          return {
            status: 200,
            body: { issues: existing ? [{ key: "KAN-9" }] : [] },
          };
        }
        return { status: 201, body: { id: "10009", key: "KAN-9" } };
      }),
    });
    expect(await port.readCreateTarget("NOPE", "intent-1")).toEqual({
      visible: false,
      markerPresent: false,
    });
    expect((await port.readCreateTarget("KAN", "intent-1")).markerPresent).toBe(
      false,
    );
    const planned = await port.planRequest(
      intent("CREATE_ISSUE", "KAN", parameters),
      null,
    );
    expect(planned).toMatchObject({
      method: "POST",
      url: `${JIRA}/rest/api/3/issue`,
      body: {
        fields: {
          project: { key: "KAN" },
          summary: "Add metrics",
          issuetype: { id: "8" },
          labels: ["akp-intent-intent-1"],
        },
      },
    });
    expect(await port.send(planned)).toEqual({
      statusCode: 201,
      response: { createdObjectId: "KAN-9" },
    });
    existing = true;
    expect((await port.readCreateTarget("KAN", "intent-1")).markerPresent).toBe(
      true,
    );
    expect(searched).toContain('labels = "akp-intent-intent-1"');
    await expect(
      port.planRequest(intent("MERGE_PULL_REQUEST", "KAN-1"), null),
    ).rejects.toMatchObject({ code: "TICKET_ACTION_NOT_SUPPORTED" });
  });

  it("names the available Jira issue types when the configured one is missing", async () => {
    const sent: string[] = [];
    const port = (issueType?: string) =>
      new JiraTicketWritePort({
        baseUrl: JIRA,
        authorizationHeader: "Basic secret",
        ...(issueType ? { issueType } : {}),
        fetchImpl: respondWith((url) => {
          sent.push(url);
          return {
            status: 200,
            body: {
              issueTypes: [
                { id: "1", name: "Subtarea", subtask: true },
                { id: "2", name: "Tarea", untranslatedName: "Tarea" },
              ],
            },
          };
        }),
      });
    const request = intent("CREATE_ISSUE", "KAN", parameters);
    await expect(port().planRequest(request, null)).rejects.toMatchObject({
      code: "JIRA_ISSUE_TYPE_NOT_AVAILABLE",
      retryable: false,
      detail: {
        configuredIssueType: "Task",
        availableIssueTypes: ["Tarea"],
      },
    });
    expect(sent.every((url) => url.includes("/createmeta/"))).toBe(true);
    expect((await port("tarea").planRequest(request, null)).body).toMatchObject(
      { fields: { issuetype: { id: "2" } } },
    );
  });

  it("takes the ordinary type of a project made in another language", async () => {
    const port = (issueType?: string) =>
      new JiraTicketWritePort({
        baseUrl: JIRA,
        authorizationHeader: "Basic secret",
        ...(issueType ? { issueType } : {}),
        fetchImpl: respondWith(() => ({
          status: 200,
          body: {
            issueTypes: [
              { id: "1", name: "Epic", hierarchyLevel: 1 },
              { id: "2", name: "Subtarea", subtask: true, hierarchyLevel: -1 },
              { id: "3", name: "Tarea", hierarchyLevel: 0 },
              { id: "4", name: "Historia", hierarchyLevel: 0 },
            ],
          },
        })),
      });
    const request = intent("CREATE_ISSUE", "KAN", parameters);
    expect((await port().planRequest(request, null)).body).toMatchObject({
      fields: { issuetype: { id: "3" } },
    });
    // One that somebody asked for is never replaced.
    await expect(port("Bug").planRequest(request, null)).rejects.toMatchObject({
      code: "JIRA_ISSUE_TYPE_NOT_AVAILABLE",
    });
  });

  it("creates a Linear issue and finds an earlier attempt by its marker", async () => {
    let existing = false;
    const port = new LinearTicketWritePort({
      authorizationHeader: "lin_key",
      fetchImpl: respondWith((_url, body) => {
        const variables = body.variables as Record<string, unknown>;
        // Like the real API: a key finds the team, but a filter needs its id.
        if (variables.teamId !== undefined && variables.teamId !== "team-uuid")
          return {
            status: 200,
            body: { errors: [{ message: "Argument Validation Error" }] },
          };
        return {
          status: 200,
          body: {
            data: String(body.query).includes("issueCreate")
              ? {
                  issueCreate: {
                    success: true,
                    issue: { id: "u-1", identifier: "WOR-9" },
                  },
                }
              : {
                  team: ["WOR", "team-uuid"].includes(String(variables.team))
                    ? { id: "team-uuid" }
                    : null,
                  issues: { nodes: existing ? [{ id: "u-1" }] : [] },
                },
          },
        };
      }),
    });
    expect((await port.readCreateTarget("team-x", "intent-1")).visible).toBe(
      false,
    );
    expect(await port.readCreateTarget("WOR", "intent-1")).toEqual({
      visible: true,
      markerPresent: false,
    });
    const planned = await port.planRequest(
      intent("CREATE_ISSUE", "WOR", parameters),
      null,
    );
    expect(planned.body).toMatchObject({
      variables: {
        input: {
          teamId: "team-uuid",
          title: "Add metrics",
          description: "Line \\*one\\*\nRef: akp-intent:intent-1",
        },
      },
    });
    expect((await port.send(planned)).response).toEqual({
      createdObjectId: "u-1",
      createdIssueKey: "WOR-9",
    });
    existing = true;
    expect((await port.readCreateTarget("WOR", "intent-1")).markerPresent).toBe(
      true,
    );
  });
});
