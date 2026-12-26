import { randomUUID } from "node:crypto";
import type { FetchLike } from "../api-client.js";
import type { CachedAccess, ConfigStore } from "./config.js";
import { CliError, EXIT, apiError, usage } from "./errors.js";

export interface Base {
  id: string;
  key: string;
  name: string;
  spaceId: string;
  space: string;
  organization: string;
  actions: string[];
}

export interface Self {
  connection: {
    id: string;
    kind: "AGENT" | "PERSON";
    clientName: string;
    allowedActions: string[];
    lifetimeDays: number;
    lastUsedAt: string;
    expiresAt: string;
  };
  person: { id: string; email: string | null; name: string | null };
  bases: Base[];
}

export interface CallOptions {
  method?: string | undefined;
  body?: unknown;
  /** A file, sent as it is. */
  bytes?: Uint8Array<ArrayBuffer>;
  /** The base the call is about, for a connection that works as an agent. */
  baseId?: string | undefined;
  sessionId?: string | undefined;
  /** The same key repeats a write without doing it twice. */
  idempotencyKey?: string | undefined;
  /** Signed with the connection itself and not with a base's credential. */
  asConnection?: boolean;
  anonymous?: boolean;
  accept?: string;
}

const LOCAL_SERVER = "http://127.0.0.1:8080";
const RETRIES = 3;
/** Questions sent with POST: they change nothing, so they need no key. */
const READS = /^\/v1\/(?:search|answer|context)(?:[/?]|$)/u;

/** Whether a request only asks. */
export const changesNothing = (method: string, route: string): boolean =>
  method === "GET" || (method === "POST" && READS.test(route));

const wait = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

const vaultOf = (body: unknown): string | undefined => {
  if (!body || typeof body !== "object") return undefined;
  const { vaultId } = body as { vaultId?: unknown };
  return typeof vaultId === "string" ? vaultId : undefined;
};

/**
 * Talks to AKP with whichever credential there is: a token of the
 * environment, as always; or the connection of 'akp auth login', exchanged
 * for an hour's credential of the base each call is about.
 */
export class AkpClient {
  readonly server: string;
  private known: Self | undefined;
  /** Exchanges under way: calls at once share one credential. */
  private readonly asking = new Map<string, Promise<CachedAccess>>();

  constructor(
    readonly store: ConfigStore,
    private readonly options: {
      env?: NodeJS.ProcessEnv;
      fetchImpl?: FetchLike;
      /** Milliseconds between tries; tests make it short. */
      patience?: number;
    } = {},
  ) {
    const env = options.env ?? process.env;
    const chosen =
      env.AKP_API_URL?.trim() || store.current().server || LOCAL_SERVER;
    this.server = chosen.replace(/\/+$/u, "");
  }

  private get environmentToken(): string | undefined {
    return (this.options.env ?? process.env).AKP_API_TOKEN?.trim() || undefined;
  }

  /** How this client signs in; null when it has nothing to sign with. */
  get signedInAs(): "ENVIRONMENT" | "AGENT" | "PERSON" | null {
    if (this.environmentToken) return "ENVIRONMENT";
    return this.store.credential()?.kind ?? null;
  }

  async call<T = unknown>(
    route: string,
    options: CallOptions = {},
  ): Promise<T> {
    const response = await this.send(route, options);
    return (await response.json().catch(() => null)) as T;
  }

  /** The answer as it comes, for files. Refusals are already errors. */
  async send(route: string, options: CallOptions = {}): Promise<Response> {
    const answer = await this.attempt(route, options, false);
    // The hour's credential may have been withdrawn before its time.
    if (
      answer.status === 401 &&
      this.signedInAs === "AGENT" &&
      !options.asConnection &&
      !options.anonymous
    ) {
      this.store.forgetAccess();
      return this.checked(await this.attempt(route, options, true));
    }
    return this.checked(answer);
  }

  private async checked(response: Response): Promise<Response> {
    if (response.ok) return response;
    const text = await response.text();
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = { code: `HTTP_${response.status}`, preview: text.slice(0, 200) };
    }
    throw apiError(response.status, body);
  }

  private async token(
    options: CallOptions,
    renew: boolean,
  ): Promise<string | null> {
    if (options.anonymous) return null;
    if (this.environmentToken && !options.asConnection)
      return this.environmentToken;
    const credential = this.store.credential();
    if (!credential)
      throw new CliError({
        code: "NOT_SIGNED_IN",
        message: "You are not signed in.",
        hint: "Run 'akp auth login'.",
        exitCode: EXIT.NOT_SIGNED_IN,
      });
    // An address from elsewhere, such as the .env of a folder, must not be
    // enough to be handed the connection of this person.
    if (credential.server !== this.server)
      throw new CliError({
        code: "ANOTHER_SERVER",
        message: `You are signed in to ${credential.server}, not to ${this.server}.`,
        hint: "Run 'akp auth login --server <address>' for that one, or use another configuration.",
        exitCode: EXIT.NOT_SIGNED_IN,
      });
    if (options.asConnection || credential.kind === "PERSON")
      return credential.token;
    const baseId =
      options.baseId ?? vaultOf(options.body) ?? (await this.base()).id;
    return (await this.access(baseId, options.sessionId, renew)).token;
  }

  /** The hour's credential for a base, from the last one or a new one. */
  async access(
    baseId: string,
    sessionId?: string,
    renew = false,
  ): Promise<CachedAccess> {
    const key = `${baseId}/${sessionId ?? ""}`;
    const kept = renew ? null : this.store.access(key);
    if (kept) return kept;
    const asking = this.asking.get(key);
    if (asking) return asking;
    const asked = this.exchange(key, baseId, sessionId).finally(() =>
      this.asking.delete(key),
    );
    this.asking.set(key, asked);
    return asked;
  }

  private async exchange(
    key: string,
    baseId: string,
    sessionId?: string,
  ): Promise<CachedAccess> {
    const access = await this.call<CachedAccess>("/v1/connections/token", {
      method: "POST",
      asConnection: true,
      body: { vaultId: baseId, ...(sessionId ? { sessionId } : {}) },
    });
    this.store.saveAccess(key, {
      token: access.token,
      expiresAt: access.expiresAt,
      spaceId: access.spaceId,
      sessionId: access.sessionId,
    });
    return access;
  }

  private async attempt(
    route: string,
    options: CallOptions,
    renew: boolean,
  ): Promise<Response> {
    const method = (options.method ?? "GET").toUpperCase();
    const token = await this.token(options, renew);
    const headers = new Headers();
    if (options.accept) headers.set("accept", options.accept);
    if (token) headers.set("authorization", `Bearer ${token}`);
    let body: Uint8Array<ArrayBuffer> | string | undefined;
    if (options.bytes) {
      headers.set("content-type", "application/octet-stream");
      body = options.bytes;
    } else if (options.body !== undefined) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(options.body);
    }
    const reads = method === "POST" && READS.test(route);
    // Every write carries a key, so trying it again cannot do it twice.
    if (
      method === "POST" &&
      !reads &&
      !options.anonymous &&
      !options.asConnection
    )
      headers.set(
        "idempotency-key",
        options.idempotencyKey ?? `akp-${randomUUID()}`,
      );
    const repeatable =
      reads ||
      ["GET", "PUT", "DELETE"].includes(method) ||
      headers.has("idempotency-key");
    let failure: unknown;
    let refusal: Response | undefined;
    // What a server that limits requests asks to wait, never over its minute.
    let asked = 0;
    for (let attempt = 0; attempt < (repeatable ? RETRIES : 1); attempt += 1) {
      if (attempt)
        await wait(
          Math.max(asked, (this.options.patience ?? 400) * 2 ** (attempt - 1)),
        );
      try {
        const response = await (this.options.fetchImpl ?? fetch)(
          `${this.server}${route}`,
          { method, headers, ...(body === undefined ? {} : { body }) },
        );
        if (
          [429, 502, 503, 504].includes(response.status) &&
          attempt < RETRIES - 1 &&
          repeatable
        ) {
          // Kept whole: it says what went wrong if trying again does not.
          asked =
            response.status === 429
              ? Math.min(Number(response.headers.get("retry-after")) || 0, 65) *
                1000
              : 0;
          refusal = new Response(await response.text(), {
            status: response.status,
          });
          continue;
        }
        // The server does not repeat a write that failed halfway, and says
        // so of the key. What matters is why it failed the first time.
        if (refusal && [409, 425].includes(response.status)) {
          const said = await response.text();
          return said.includes("IDEMPOTENCY_")
            ? refusal
            : new Response(said, { status: response.status });
        }
        return response;
      } catch (error) {
        failure = error;
      }
    }
    throw new CliError({
      code: "SERVER_UNREACHABLE",
      message: `There is no answer from ${this.server}.`,
      hint: "Check the address with 'akp config get server' and that the server is running.",
      exitCode: EXIT.UNAVAILABLE,
      details: failure instanceof Error ? failure.message : String(failure),
    });
  }

  /** Who this is and which bases it reaches. */
  async self(): Promise<Self> {
    if (this.known) return this.known;
    if (this.signedInAs !== "ENVIRONMENT")
      return (this.known = await this.call<Self>("/v1/connections/self", {
        asConnection: true,
      }));
    // A token of the environment is described with what it can list.
    const [session, registry] = await Promise.all([
      this.call<{ actor: { id: string; email?: string } | null }>(
        "/v1/auth/session",
      ),
      this.call<{ vaults: Array<Record<string, string>> }>("/v1/vaults"),
    ]);
    return (this.known = {
      connection: {
        id: "environment",
        kind: "PERSON",
        clientName: "AKP_API_TOKEN",
        allowedActions: [],
        lifetimeDays: 0,
        lastUsedAt: "",
        expiresAt: "",
      },
      person: {
        id: session.actor?.id ?? "",
        email: session.actor?.email ?? null,
        name: null,
      },
      bases: registry.vaults.map((vault) => ({
        id: vault.id!,
        key: vault.vault_key ?? "",
        name: vault.name ?? "",
        spaceId: vault.space_id!,
        space: "",
        organization: "",
        actions: [],
      })),
    });
  }

  /** The base a command works in: the one named, the usual one or the only one. */
  async base(selector?: string): Promise<Base> {
    const { bases } = await this.self();
    const wanted =
      selector?.trim() ||
      (this.options.env ?? process.env).AKP_BASE?.trim() ||
      this.store.current().base;
    if (!wanted) {
      if (bases.length === 1) return bases[0]!;
      throw usage(
        bases.length
          ? "There are several bases: say which one."
          : "You do not reach any base yet.",
        bases.length
          ? `Use --base <name>, or 'akp config set base <name>'. They are: ${bases.map(({ name }) => name).join(", ")}.`
          : "Ask whoever runs your space, or create one with 'akp base create'.",
      );
    }
    const same = (value: string) =>
      value.trim().toLocaleLowerCase() === wanted.toLocaleLowerCase();
    const matches = bases.filter(
      ({ id, key, name }) => same(id) || same(key) || same(name),
    );
    if (matches.length === 1) return matches[0]!;
    if (matches.length)
      throw usage(
        `Several bases are called ${wanted}.`,
        `Use the key of one: ${matches.map(({ key }) => key).join(", ")}.`,
      );
    throw new CliError({
      code: "BASE_NOT_AVAILABLE",
      message: `There is no base called ${wanted} that you can reach.`,
      hint: "Run 'akp base list' to see them.",
      exitCode: EXIT.NOT_FOUND,
    });
  }
}
