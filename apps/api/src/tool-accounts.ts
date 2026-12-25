import type { ToolProvider } from "@akp/postgres";

/** What a person gives to connect a tool. The token goes only to its tool. */
export interface ToolAccess {
  provider: ToolProvider;
  token: string;
  /** Jira Cloud signs in with the e-mail of the account and its token. */
  email?: string | undefined;
  site?: string | undefined;
}

export interface ToolAccount {
  account: string;
  /** What this account reaches: repositories, projects or teams. */
  places: Array<{ id: string; name: string }>;
}

/** A refusal said by the tool, in words the console can explain. */
export class ToolAccountError extends Error {
  constructor(
    readonly code:
      | "TOOL_TOKEN_REFUSED"
      | "TOOL_PERMISSION_MISSING"
      | "TOOL_SITE_INVALID"
      | "TOOL_UNREACHABLE",
  ) {
    super(code);
    this.name = "ToolAccountError";
  }
}

const PLACES = 100;
const PATIENCE_MS = 15_000;
type Reply = Record<string, unknown>;

const record = (value: unknown): Reply =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Reply)
    : {};
const list = (value: unknown): Reply[] =>
  Array.isArray(value) ? value.map(record) : [];
const text = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

/** The address of a Jira Cloud site, from however it was written. */
export function jiraSite(written: string): string {
  const name = written
    .trim()
    .replace(/^https?:\/\//iu, "")
    .split(/[/?#]/u)[0]!
    .toLowerCase();
  const host = name.includes(".") ? name : `${name}.atlassian.net`;
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.atlassian\.net$/u.test(host))
    throw new ToolAccountError("TOOL_SITE_INVALID");
  return `https://${host}`;
}

/** The secret as the connectors keep it, ready for its Authorization. */
export const storedSecret = ({ provider, token, email }: ToolAccess): string =>
  provider === "jira" ? `${email ?? ""}:${token}` : token;

/** Asks the tool who the token belongs to and what it can see. */
export async function readToolAccount(
  access: ToolAccess,
  fetchImpl: typeof fetch = fetch,
): Promise<ToolAccount> {
  const ask = async (url: string, init: RequestInit = {}): Promise<unknown> => {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(PATIENCE_MS),
      });
    } catch {
      throw new ToolAccountError("TOOL_UNREACHABLE");
    }
    if (response.status === 401)
      throw new ToolAccountError("TOOL_TOKEN_REFUSED");
    if (response.status === 403)
      throw new ToolAccountError("TOOL_PERMISSION_MISSING");
    if (response.status === 404 && access.provider === "jira")
      throw new ToolAccountError("TOOL_SITE_INVALID");
    if (!response.ok) throw new ToolAccountError("TOOL_UNREACHABLE");
    return response.json().catch(() => {
      throw new ToolAccountError("TOOL_UNREACHABLE");
    });
  };

  if (access.provider === "github") {
    const headers = {
      accept: "application/vnd.github+json",
      "user-agent": "akp-connector",
      authorization: `Bearer ${access.token}`,
    };
    const user = record(await ask("https://api.github.com/user", { headers }));
    const repositories = list(
      await ask(
        `https://api.github.com/user/repos?per_page=${PLACES}&sort=pushed`,
        { headers },
      ),
    );
    return {
      account: text(user.login),
      places: repositories.flatMap((repository) => {
        const name = text(repository.full_name);
        return name ? [{ id: name.toLowerCase(), name }] : [];
      }),
    };
  }

  if (access.provider === "linear") {
    const reply = record(
      await ask("https://api.linear.app/graphql", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: access.token,
        },
        body: JSON.stringify({
          query: `{ viewer { name organization { name } } teams(first: ${PLACES}) { nodes { id name } } }`,
        }),
      }),
    );
    if (reply.errors) throw new ToolAccountError("TOOL_TOKEN_REFUSED");
    const data = record(reply.data);
    const viewer = record(data.viewer);
    const organization = text(record(viewer.organization).name);
    return {
      account: [text(viewer.name), organization].filter(Boolean).join(", "),
      places: list(record(data.teams).nodes).flatMap((team) =>
        text(team.id) ? [{ id: text(team.id), name: text(team.name) }] : [],
      ),
    };
  }

  const site = jiraSite(access.site ?? "");
  const headers = {
    accept: "application/json",
    authorization: `Basic ${Buffer.from(storedSecret(access)).toString("base64")}`,
  };
  const user = record(await ask(`${site}/rest/api/3/myself`, { headers }));
  const projects = record(
    await ask(`${site}/rest/api/3/project/search?maxResults=${PLACES}`, {
      headers,
    }),
  );
  return {
    account: `${text(user.displayName)}, ${new URL(site).hostname}`,
    places: list(projects.values).flatMap((project) =>
      text(project.key)
        ? [
            {
              id: text(project.key),
              name: `${text(project.name)} (${text(project.key)})`,
            },
          ]
        : [],
    ),
  };
}
