/**
 * A stateful simulated GitHub REST v3 for issues and pull requests, used by
 * the write-back tests. No request leaves the process.
 */
export type FakeGitHubItem = {
  number: number;
  pullRequest: boolean;
  state: "open" | "closed";
  stateReason: string | null;
  merged: boolean;
  assignees: number[];
  labels: string[];
  updatedAt: string;
  comments: Array<{ id: number; body: string }>;
  title: string;
  body: string;
  /** Pull request state served by the pulls endpoints. */
  requestedReviewers: string[];
  mergeable: boolean | null;
  mergeableState: string;
  headSha: string;
  mergeMethod: string | null;
};

export type FakeGitHubCall = {
  method: string;
  url: string;
  body: Record<string, unknown> | undefined;
  auth: string;
};

export class FakeGitHub {
  readonly items = new Map<string, FakeGitHubItem>();
  readonly repositoryLabels = new Map<string, Set<string>>();
  readonly calls: FakeGitHubCall[] = [];
  /** When false, creating a repository label answers 403. */
  canCreateLabels = true;
  /** Responses served (and consumed) before normal handling. */
  readonly queued: Array<{
    status: number;
    headers?: Record<string, string>;
    body?: unknown;
  }> = [];
  private clock = Date.parse("2026-12-14T10:00:00Z");
  private nextId = 1000;

  constructor(private readonly authorization: string) {}

  tick(): string {
    this.clock += 60_000;
    return new Date(this.clock).toISOString().replace(".000Z", "Z");
  }

  add(
    repository: string,
    item: Partial<FakeGitHubItem> & { number: number },
  ): FakeGitHubItem {
    const created: FakeGitHubItem = {
      pullRequest: false,
      state: "open",
      stateReason: null,
      merged: false,
      assignees: [],
      labels: [],
      updatedAt: this.tick(),
      comments: [],
      title: `Item ${item.number}`,
      body: "",
      requestedReviewers: [],
      mergeable: true,
      mergeableState: "clean",
      headSha: "a".repeat(40),
      mergeMethod: null,
      ...item,
    };
    this.items.set(`${repository}#${item.number}`, created);
    this.addRepository(repository);
    return created;
  }

  addRepository(repository: string): void {
    if (!this.repositoryLabels.has(repository)) {
      this.repositoryLabels.set(repository, new Set());
    }
  }

  get mutations(): FakeGitHubCall[] {
    return this.calls.filter((call) => call.method !== "GET");
  }

  private issueJson(repository: string, item: FakeGitHubItem) {
    return {
      id: 9_000_000 + item.number,
      number: item.number,
      title: item.title,
      body: item.body,
      state: item.state,
      state_reason: item.stateReason,
      updated_at: item.updatedAt,
      html_url: `https://github.com/${repository}/${item.pullRequest ? "pull" : "issues"}/${item.number}`,
      labels: item.labels.map((name) => ({ name })),
      assignees: item.assignees.map((id) => ({ id })),
      user: { id: 1 },
      ...(item.pullRequest
        ? {
            pull_request: {
              merged_at: item.merged ? item.updatedAt : null,
            },
          }
        : {}),
    };
  }

  readonly fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = String(init?.method ?? "GET");
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = init?.body
      ? (JSON.parse(String(init.body)) as Record<string, unknown>)
      : undefined;
    this.calls.push({
      method,
      url: url.toString(),
      body,
      auth: headers.authorization ?? "",
    });
    const json = (
      status: number,
      payload?: unknown,
      extra: Record<string, string> = {},
    ) =>
      new Response(payload === undefined ? null : JSON.stringify(payload), {
        status,
        headers: { "content-type": "application/json", ...extra },
      });
    const queued = this.queued.shift();
    if (queued) return json(queued.status, queued.body ?? {}, queued.headers);
    if (url.origin !== "https://api.github.com") return json(599, {});
    if (headers.authorization !== this.authorization) {
      return json(401, { message: "Bad credentials" });
    }
    const label = /^\/repos\/([^/]+\/[^/]+)\/labels(?:\/([^/]+))?$/u.exec(
      url.pathname,
    );
    if (label) {
      const repository = label[1]!;
      const names = this.repositoryLabels.get(repository);
      if (!names) return json(404, {});
      if (method === "GET" && label[2]) {
        const name = decodeURIComponent(label[2]);
        return names.has(name) ? json(200, { name }) : json(404, {});
      }
      if (method === "POST" && !label[2]) {
        if (!this.canCreateLabels) {
          return json(403, {
            message: "Resource not accessible by personal access token",
          });
        }
        const name = String(body?.name);
        if (names.has(name)) return json(422, {});
        names.add(name);
        return json(201, { name });
      }
      return json(405, {});
    }
    const issues = /^\/repos\/([^/]+\/[^/]+)\/issues$/u.exec(url.pathname);
    if (issues) {
      const repository = issues[1]!;
      if (!this.repositoryLabels.has(repository)) return json(404, {});
      const all = [...this.items.entries()].filter(([key]) =>
        key.startsWith(`${repository}#`),
      );
      if (method === "GET") {
        return json(
          200,
          all.map(([, item]) => this.issueJson(repository, item)).reverse(),
        );
      }
      if (method === "POST") {
        const created = this.add(repository, {
          number: 500 + all.length,
          title: String(body?.title),
          body: String(body?.body),
        });
        return json(201, this.issueJson(repository, created));
      }
      return json(405, {});
    }
    const pull =
      /^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)(\/merge|\/requested_reviewers)?$/u.exec(
        url.pathname,
      );
    if (pull) {
      const item = this.items.get(`${pull[1]}#${pull[2]}`);
      if (!item?.pullRequest) return json(404, {});
      const pullJson = () => ({
        ...this.issueJson(pull[1]!, item),
        draft: false,
        merged: item.merged,
        mergeable: item.mergeable,
        mergeable_state: item.mergeableState,
        head: { sha: item.headSha },
        requested_reviewers: item.requestedReviewers.map((login) => ({
          login,
        })),
      });
      if (method === "GET" && !pull[3]) return json(200, pullJson());
      if (method === "PATCH" && !pull[3]) {
        item.state = body?.state === "closed" ? "closed" : item.state;
        item.updatedAt = this.tick();
        return json(200, pullJson());
      }
      if (method === "POST" && pull[3] === "/requested_reviewers") {
        item.requestedReviewers.push(...((body?.reviewers as string[]) ?? []));
        return json(201, pullJson());
      }
      if (method === "PUT" && pull[3] === "/merge") {
        if (body?.sha !== item.headSha) return json(409, {});
        if (!["clean", "has_hooks"].includes(item.mergeableState)) {
          return json(405, {});
        }
        item.merged = true;
        item.state = "closed";
        item.mergeMethod = String(body?.merge_method);
        item.updatedAt = this.tick();
        return json(200, { merged: true, sha: "e".repeat(40) });
      }
      return json(405, {});
    }
    const match =
      /^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)(\/comments|\/labels(?:\/[^/]+)?)?$/u.exec(
        url.pathname,
      );
    if (!match) return json(404, {});
    const repository = match[1]!;
    const item = this.items.get(`${repository}#${match[2]}`);
    if (!item) return json(404, {});
    const suffix = match[3] ?? "";
    if (method === "GET" && suffix === "") {
      return json(200, this.issueJson(repository, item));
    }
    if (method === "GET" && suffix === "/comments") {
      const page = Number(url.searchParams.get("page") ?? "1");
      const perPage = Number(url.searchParams.get("per_page") ?? "30");
      const slice = item.comments.slice((page - 1) * perPage, page * perPage);
      const more = item.comments.length > page * perPage;
      return json(
        200,
        slice,
        more
          ? {
              link: `<${url.origin}${url.pathname}?page=${page + 1}>; rel="next"`,
            }
          : {},
      );
    }
    if (method === "POST" && suffix === "/comments") {
      const comment = { id: this.nextId++, body: String(body?.body) };
      item.comments.push(comment);
      item.updatedAt = this.tick();
      return json(201, comment);
    }
    if (method === "POST" && suffix === "/labels") {
      const names = this.repositoryLabels.get(repository)!;
      for (const name of (body?.labels as string[]) ?? []) {
        // GitHub would create a missing label here; the simulation requires
        // the adapter to have created it explicitly.
        if (!names.has(name)) return json(422, {});
        if (!item.labels.includes(name)) item.labels.push(name);
      }
      item.updatedAt = this.tick();
      return json(
        200,
        item.labels.map((name) => ({ name })),
      );
    }
    if (method === "DELETE" && suffix.startsWith("/labels/")) {
      const name = decodeURIComponent(suffix.slice("/labels/".length));
      if (!item.labels.includes(name)) return json(404, {});
      item.labels = item.labels.filter((label) => label !== name);
      item.updatedAt = this.tick();
      return json(200, []);
    }
    if (method === "PATCH" && suffix === "") {
      if (item.pullRequest)
        return json(418, {
          message:
            "simulation: AKP closes a pull request only through the pulls endpoint",
        });
      item.state = body?.state === "closed" ? "closed" : item.state;
      item.stateReason = String(body?.state_reason ?? "");
      item.updatedAt = this.tick();
      return json(200, this.issueJson(repository, item));
    }
    return json(405, {});
  }) as typeof fetch;
}
