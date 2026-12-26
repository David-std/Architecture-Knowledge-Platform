import { randomUUID } from "node:crypto";
import { Postgres } from "@akp/postgres";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  callApi,
  createAccount,
  signInAtConsole,
  type ConsoleSession,
} from "./console-session.js";

const run = randomUUID().slice(0, 8);
const password = `correct horse ${run}`;
const MOST = 12;

let db: Postgres;
let app: FastifyInstance;
let ana: ConsoleSession;
let eva: ConsoleSession;

beforeAll(async () => {
  process.env.NODE_ENV = "test";
  process.env.AKP_REQUESTS_PER_MINUTE = String(MOST);
  db = new Postgres(process.env.DATABASE_URL!);
  const { buildServer } = await import("../src/server.js");
  app = buildServer();
  const person = async (name: string) => {
    const email = `${name}-${run}@example.test`;
    await createAccount(db, { email, name, password });
    return signInAtConsole(app, { email, password });
  };
  ana = await person("ana");
  eva = await person("eva");
}, 120_000);

afterAll(async () => {
  delete process.env.AKP_REQUESTS_PER_MINUTE;
  await app?.close();
  await db?.pool.end().catch(() => undefined);
});

describe("the limit of requests", () => {
  const who = (session: ConsoleSession) =>
    callApi(app, session, "GET", "/v1/auth/session");

  it("counts each person apart, though they share an address", async () => {
    const statuses = [];
    for (let time = 0; time <= MOST; time += 1)
      statuses.push((await who(ana)).status);
    expect(statuses.slice(0, MOST)).toEqual(Array(MOST).fill(200));
    expect(statuses.at(-1)).toBe(429);
    expect((await who(ana)).body).toMatchObject({
      code: "REQUEST_LIMIT_REACHED",
      retryAfterSeconds: expect.any(Number),
    });
    expect((await who(eva)).status).toBe(200);
  });

  it("turns away an address that keeps trying credentials, and nobody else", async () => {
    const attempt = (address: string, token = randomUUID()) =>
      app.inject({
        method: "GET",
        url: "/v1/auth/session",
        remoteAddress: address,
        headers: { authorization: `Bearer ${token}` },
      });
    const statuses = [];
    for (let time = 0; time <= MOST + 1; time += 1)
      statuses.push((await attempt("203.0.113.7")).statusCode);
    expect(statuses[0]).toBe(401);
    expect(statuses.at(-1)).toBe(429);
    const refused = await attempt("203.0.113.7");
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(0);
    expect((await attempt("203.0.113.8")).statusCode).toBe(401);
  });

  it("never stops what watches over the server", async () => {
    for (let time = 0; time <= MOST * 2; time += 1)
      expect((await app.inject({ url: "/health/liveness" })).statusCode).toBe(
        200,
      );
  });
});
