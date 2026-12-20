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
      ...item,
    };
    this.items.set(`${repository}#${item.number}`, created);
    if (!this.repositoryLabels.has(repository)) {
      this.repositoryLabels.set(repository, new Set());
    }
    return created;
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
          message: "simulation: AKP must never close a pull request",
        });
      item.state = body?.state === "closed" ? "closed" : item.state;
      item.stateReason = String(body?.state_reason ?? "");
      item.updatedAt = this.tick();
      return json(200, this.issueJson(repository, item));
    }
    return json(405, {});
  }) as typeof fetch;
}
