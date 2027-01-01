import { createAkpApi, type AkpApi } from "./api.js";

interface Base {
  id: string;
  key: string;
  name: string;
  spaceId: string;
}

export interface ConnectionSelf {
  connection: {
    kind: "AGENT" | "PERSON";
    allowedActions: string[];
  };
  bases: Base[];
}

interface Access {
  api: AkpApi;
  until: number;
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** Short: a base that its person no longer reaches is not named either. */
const SELF_FOR = 5_000;

/** Status in the message of a failed call, as createAkpApi writes it. */
const statusOf = (error: unknown): number =>
  Number(
    /^AKP API (\d{3}):/u.exec(error instanceof Error ? error.message : "")?.[1],
  );

/**
 * The API for the connection of one person's application. The connection only
 * says who it is: each call is made with an hour's credential of the vault it
 * is about, so that everything the API decides about agents applies.
 */
export class ConnectionApi implements AkpApi {
  private readonly own: AkpApi;
  private readonly accesses = new Map<string, Promise<Access>>();
  /** Where a document, source or review was found, not to look twice. */
  private readonly places = new Map<string, string>();
  private known: { self: Promise<ConnectionSelf>; until: number } | undefined;

  constructor(
    private readonly options: {
      base: string;
      connection: string;
      fetchImpl?: typeof fetch;
    },
  ) {
    this.own = this.apiWith(options.connection);
  }

  private apiWith(token: string): AkpApi {
    return createAkpApi({
      base: this.options.base,
      token,
      ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {}),
    });
  }

  self(): Promise<ConnectionSelf> {
    if (!this.known || this.known.until < Date.now()) {
      const self = this.own.json(
        "/v1/connections/self",
      ) as Promise<ConnectionSelf>;
      this.known = { self, until: Date.now() + SELF_FOR };
      self.catch(() => {
        this.known = undefined;
      });
    }
    return this.known.self;
  }

  private access(vaultId: string, sessionId?: string): Promise<Access> {
    const key = `${vaultId}/${sessionId ?? ""}`;
    const kept = this.accesses.get(key);
    if (kept) return kept;
    const asked = (async () => {
      const given = (await this.own.json("/v1/connections/token", {
        method: "POST",
        body: JSON.stringify({ vaultId, ...(sessionId ? { sessionId } : {}) }),
      })) as { token: string; expiresAt: string };
      return {
        api: this.apiWith(given.token),
        until: Date.parse(given.expiresAt) - 60_000,
      };
    })();
    this.accesses.set(key, asked);
    asked.then(
      ({ until }) => {
        const left = Math.max(0, until - Date.now());
        setTimeout(() => this.accesses.delete(key), left).unref();
      },
      () => this.accesses.delete(key),
    );
    return asked;
  }

  private async callIn(
    vaultId: string,
    sessionId: string | undefined,
    route: string,
    init?: RequestInit,
  ): Promise<Response> {
    try {
      return await (await this.access(vaultId, sessionId)).api.raw(route, init);
    } catch (error) {
      if (statusOf(error) !== 401) throw error;
      // Withdrawn before its time: with a new one, or not at all.
      this.accesses.delete(`${vaultId}/${sessionId ?? ""}`);
      return (await this.access(vaultId, sessionId)).api.raw(route, init);
    }
  }

  async raw(route: string, init?: RequestInit): Promise<Response> {
    const self = await this.self();
    // A person's own connection is an API token of theirs.
    if (self.connection.kind === "PERSON") return this.own.raw(route, init);
    const url = new URL(route, "http://akp.invalid");
    const reads = (init?.method ?? "GET") === "GET";
    if (reads && url.pathname === "/v1/vaults")
      return Response.json({
        vaults: self.bases.map(({ id, key, name, spaceId }) => ({
          id,
          vault_key: key,
          name,
          space_id: spaceId,
        })),
      });
    if (reads && url.pathname === "/v1/sessions")
      return this.own.raw("/v1/connections/self/sessions");

    const sessionId = new RegExp(`^/v1/sessions/(${UUID})(?:/|$)`, "iu").exec(
      url.pathname,
    )?.[1];
    if (sessionId) {
      const { sessions } = (await this.own.json(
        "/v1/connections/self/sessions",
      )) as { sessions: Array<{ id: string; vaultId: string }> };
      const session = sessions.find(({ id }) => id === sessionId);
      if (!session)
        throw new Error(
          "AKP_SESSION_NOT_YOURS: your person does not take part in that session; see akp_list_sessions.",
        );
      return this.callIn(session.vaultId, sessionId, route, init);
    }

    const body =
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as { vaultId?: unknown; vaultIds?: unknown })
        : {};
    const named =
      new RegExp(`^/v1/vaults/(${UUID})(?:/|$)`, "iu").exec(
        url.pathname,
      )?.[1] ??
      url.searchParams.get("vaultId") ??
      (typeof body?.vaultId === "string" ? body.vaultId : undefined) ??
      (Array.isArray(body?.vaultIds) && typeof body.vaultIds[0] === "string"
        ? body.vaultIds[0]
        : undefined);
    const [only, another] = self.bases;
    if (named) return this.callIn(named, undefined, route, init);
    if (!only)
      throw new Error(
        "AKP_NO_VAULTS: your person does not reach any knowledge base yet.",
      );
    if (!another) return this.callIn(only.id, undefined, route, init);

    // Something known by its own id: it is in one of the vaults.
    const thing = url.pathname.split("/").slice(0, 4).join("/");
    const place = this.places.get(thing);
    if (place) return this.callIn(place, undefined, route, init);
    if (!reads && thing.split("/")[3]) {
      // Reading it says where it is; what may not be read is asked for below.
      await this.raw(thing).catch(() => undefined);
      const found = this.places.get(thing);
      if (found) return this.callIn(found, undefined, route, init);
    }
    if (!reads)
      throw new Error(
        `AKP_VAULT_REQUIRED: say which vault with vaultId, or read the item first. They are: ${self.bases.map(({ id, name }) => `${name} (${id})`).join(", ")}.`,
      );
    let last: unknown;
    for (const { id } of self.bases) {
      try {
        const answer = await this.callIn(id, undefined, route, init);
        if (thing.split("/")[3]) {
          if (this.places.size > 5000) this.places.clear();
          this.places.set(thing, id);
        }
        return answer;
      } catch (error) {
        last = error;
        // Not there, or this agent may not work there: it may be in another.
        if (![403, 404].includes(statusOf(error))) throw error;
      }
    }
    throw last;
  }

  async json(route: string, init?: RequestInit): Promise<unknown> {
    return (await this.raw(route, init)).json();
  }

  write(
    route: string,
    idempotencyKey: string,
    body: unknown,
  ): Promise<unknown> {
    return this.json(route, {
      method: "POST",
      headers: { "idempotency-key": idempotencyKey },
      body: JSON.stringify(body),
    });
  }
}
