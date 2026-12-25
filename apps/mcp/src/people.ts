import { createHash, timingSafeEqual } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ConnectionApi } from "./connection-api.js";
import { createMcpServer } from "./server.js";

const digest = (value: string) => createHash("sha256").update(value).digest();
const IDLE = 15 * 60_000;
const MOST = 1000;

/**
 * One server for many people. Each request brings the connection of its
 * person; their credentials are kept apart, by a digest of that connection,
 * and forgotten after a while without use.
 */
export function serverForPeople(options: {
  base: string;
  /** The single credential of an installation for one person. */
  shared?: { token: string; server: () => McpServer } | undefined;
  fetchImpl?: typeof fetch;
}): (token: string) => Promise<McpServer | null> {
  const people = new Map<string, { api: ConnectionApi; seen: number }>();
  return async (token) => {
    if (
      options.shared &&
      timingSafeEqual(digest(token), digest(options.shared.token))
    )
      return options.shared.server();
    if (!/^akpc_[A-Za-z0-9_-]{43}$/u.test(token)) return null;
    const now = Date.now();
    // Last in the map is last seen, so the first ones are the oldest.
    for (const [key, { seen }] of people)
      if (seen < now - IDLE || people.size > MOST) people.delete(key);
      else break;
    const key = digest(token).toString("hex");
    const api =
      people.get(key)?.api ??
      new ConnectionApi({
        base: options.base,
        connection: token,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      });
    people.delete(key);
    people.set(key, { api, seen: now });
    try {
      const { connection } = await api.self();
      return createMcpServer({
        api,
        agentActions:
          connection.kind === "AGENT" ? connection.allowedActions : null,
      });
    } catch (error) {
      people.delete(key);
      if (error instanceof Error && error.message.startsWith("AKP API 401:"))
        return null;
      throw error;
    }
  };
}
