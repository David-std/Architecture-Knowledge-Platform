import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { actorOf, routePath } from "./auth.js";

const WINDOW_MS = 60_000;

/** How many of each there have been in the minute that is running. */
export class MinuteCount {
  private readonly seen = new Map<string, { count: number; until: number }>();
  private swept = 0;

  constructor(private readonly now: () => number = Date.now) {}

  add(key: string): void {
    const now = this.now();
    const one = this.seen.get(key);
    if (one && one.until > now) one.count += 1;
    else this.seen.set(key, { count: 1, until: now + WINDOW_MS });
    if (now - this.swept < WINDOW_MS) return;
    this.swept = now;
    for (const [old, { until }] of this.seen)
      if (until <= now) this.seen.delete(old);
  }

  /** Seconds to wait when there have been more than `most`, or nothing. */
  waitOver(key: string, most: number): number | null {
    const now = this.now();
    const one = this.seen.get(key);
    return one && one.until > now && one.count > most
      ? Math.ceil((one.until - now) / 1000)
      : null;
  }
}

const refuse = (reply: FastifyReply, seconds: number) =>
  reply
    .code(429)
    .header("retry-after", String(seconds))
    .send({
      code: "REQUEST_LIMIT_REACHED",
      message: `Too many requests in a minute. Try again in ${seconds} seconds.`,
      retryAfterSeconds: seconds,
    });

const isApi = (request: FastifyRequest) =>
  routePath(request).startsWith("/v1/");

/**
 * Turns away an address that keeps bringing credentials that are not valid,
 * before they are looked up. To be called before authentication.
 */
export function limitRefusedCredentials(
  app: FastifyInstance,
  most: number,
): void {
  const refused = new MinuteCount();
  app.addHook("onRequest", async (request, reply) => {
    const wait = isApi(request) ? refused.waitOver(request.ip, most) : null;
    if (wait !== null) return refuse(reply, wait);
  });
  app.addHook("onResponse", async (request, reply) => {
    if (reply.statusCode === 401 && isApi(request)) refused.add(request.ip);
  });
}

/**
 * Limits what each person and each agent asks for in a minute, wherever they
 * come from: the people of a console share its address, and an agent that runs
 * wild must not shut its person out. Whoever has not signed in counts by
 * address. To be called after authentication.
 */
export function limitRequests(app: FastifyInstance, most: number): void {
  const asked = new MinuteCount();
  app.addHook("preHandler", async (request, reply) => {
    if (!isApi(request) || reply.sent) return;
    const actor = actorOf(request);
    const key = actor
      ? actor.principalKind === "HUMAN"
        ? `person ${actor.id}`
        : `principal ${actor.principalId}`
      : `address ${request.ip}`;
    asked.add(key);
    const wait = asked.waitOver(key, most);
    if (wait !== null) return refuse(reply, wait);
  });
}
