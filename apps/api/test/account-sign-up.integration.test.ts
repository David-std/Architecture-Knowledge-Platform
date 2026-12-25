import { randomUUID } from "node:crypto";
import { Postgres } from "@akp/postgres";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { callApi, signInAtConsole } from "./console-session.js";

const run = randomUUID().slice(0, 8);
const password = `correct horse ${run}`;
let db: Postgres;
let app: FastifyInstance;

const signUp = async (body: object, address = "203.0.113.7") => {
  const response = await app.inject({
    method: "POST",
    url: "/v1/auth/sign-up",
    remoteAddress: address,
    payload: { displayName: "Ana", password, team: `Garden ${run}`, ...body },
  });
  return { status: response.statusCode, body: response.json() };
};

beforeAll(async () => {
  process.env.NODE_ENV = "test";
  delete process.env.AKP_SIGN_UP;
  db = new Postgres(process.env.DATABASE_URL!);
  const { buildServer } = await import("../src/server.js");
  app = buildServer();
}, 120_000);

afterEach(() => {
  delete process.env.AKP_SIGN_UP;
  delete process.env.AKP_OIDC_ISSUER;
});

afterAll(async () => {
  await app?.close();
  await db?.pool.end().catch(() => undefined);
});

describe("making an account on one's own", () => {
  it("is closed unless the operator opens it, and beside a company sign-in", async () => {
    const email = `closed-${run}@example.test`;
    expect((await signUp({ email })).body.code).toBe("SIGN_UP_CLOSED");
    process.env.AKP_SIGN_UP = "open";
    process.env.AKP_OIDC_ISSUER = "https://sso.example.test";
    expect((await signUp({ email })).body.code).toBe("SIGN_UP_CLOSED");
  });

  it("gives a place of one's own and nothing of anybody else's", async () => {
    process.env.AKP_SIGN_UP = "open";
    const email = `ana-${run}@example.test`;
    const made = await signUp({ email: ` ${email.toUpperCase()} ` });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const session = await signInAtConsole(app, { email, password });
    const { vaults } = (await callApi(app, session, "GET", "/v1/vaults")).body;
    expect(vaults.map(({ id }: { id: string }) => id)).toEqual([
      made.body.vaultId,
    ]);
    const { organizations } = (
      await callApi(app, session, "GET", "/v1/organizations")
    ).body;
    expect(organizations).toHaveLength(1);
    expect(organizations[0].role).toBe("OWNER");
  });

  it("never touches an account that is already there", async () => {
    process.env.AKP_SIGN_UP = "open";
    const email = `invited-${run}@example.test`;
    await db.pool.query(
      "insert into users(email,display_name) values($1,'Invited')",
      [email],
    );
    const taken = await signUp({ email });
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe("ACCOUNT_EXISTS");
    const kept = await db.pool.query(
      "select password_hash,display_name from users where email=$1",
      [email],
    );
    expect(kept.rows).toEqual([
      { password_hash: null, display_name: "Invited" },
    ]);
  });

  it("refuses a weak password, and too many attempts from one address", async () => {
    process.env.AKP_SIGN_UP = "open";
    const weak = { email: `weak-${run}@example.test`, password: "short" };
    expect((await signUp(weak, "203.0.113.8")).status).toBe(422);
    for (let attempt = 0; attempt < 9; attempt += 1)
      await signUp(weak, "203.0.113.8");
    expect((await signUp(weak, "203.0.113.8")).status).toBe(429);
  });
});

describe("a person's own account", () => {
  it("changes its name and password, and closes the other sessions", async () => {
    process.env.AKP_SIGN_UP = "open";
    const email = `own-${run}@example.test`;
    const made = await signUp({ email }, "203.0.113.9");
    expect(made.status).toBe(201);
    const here = await signInAtConsole(app, { email, password });
    const other = await signInAtConsole(app, { email, password });
    const shown = (await callApi(app, here, "GET", "/v1/account")).body.account;
    expect(shown).toMatchObject({ email, hasPassword: true });
    expect(shown.sessions).toHaveLength(2);
    expect(JSON.stringify(shown)).not.toContain("scrypt");

    await callApi(app, here, "PATCH", "/v1/account", { displayName: "Ana R." });
    const change = (currentPassword: string, newPassword: string) =>
      callApi(app, here, "POST", "/v1/account/password", {
        currentPassword,
        newPassword,
      });
    const next = `another phrase ${run}`;
    expect((await change("not this one", next)).body.code).toBe(
      "CURRENT_PASSWORD_WRONG",
    );
    expect((await change(password, "short")).body.code).toBe(
      "PASSWORD_NOT_ACCEPTED",
    );
    expect((await change(password, next)).body).toEqual({ closedSessions: 1 });
    expect((await callApi(app, other, "GET", "/v1/account")).status).toBe(401);
    const again = await signInAtConsole(app, { email, password: next });
    expect(
      (await callApi(app, again, "GET", "/v1/account")).body.account
        .displayName,
    ).toBe("Ana R.");
  });

  it("renames a space and a base, and closes the base without losing it", async () => {
    process.env.AKP_SIGN_UP = "open";
    const email = `names-${run}@example.test`;
    const { body: place } = await signUp({ email }, "203.0.113.10");
    const owner = await signInAtConsole(app, { email, password });
    const outsider = await (async () => {
      const mail = `outside-${run}@example.test`;
      await signUp({ email: mail }, "203.0.113.11");
      return signInAtConsole(app, { email: mail, password });
    })();
    const base = `/v1/vaults/${place.vaultId}`;
    const space = `/v1/spaces/${place.spaceId}`;
    for (const route of [base, space])
      expect(
        (await callApi(app, outsider, "PATCH", route, { name: "Mine" })).status,
      ).toBe(404);
    expect(
      (await callApi(app, owner, "PATCH", space, { name: "Course" })).status,
    ).toBe(200);
    // Seen until now for being in the space; closing it must not lock them out.
    await db.pool.query("delete from vault_memberships where vault_id=$1", [
      place.vaultId,
    ]);
    const changed = await callApi(app, owner, "PATCH", base, {
      name: "Notes",
      visibility: "PRIVATE",
    });
    expect(changed.body.base).toMatchObject({
      name: "Notes",
      visibility: "PRIVATE",
    });
    const { vaults } = (await callApi(app, owner, "GET", "/v1/vaults")).body;
    expect(vaults).toMatchObject([{ name: "Notes" }]);
    expect((await callApi(app, owner, "PATCH", base, {})).status).toBe(400);

    const cover = `${base}/cover`;
    const covered = async () =>
      (await callApi(app, owner, "GET", "/v1/vaults")).body.vaults[0].cover;
    const put = (who: typeof owner, body: object) =>
      callApi(app, who, "PUT", cover, body);
    expect(await covered()).toBeNull();
    expect((await put(outsider, { design: "tinta" })).status).toBe(404);
    expect((await put(owner, { design: "tinta" })).status).toBe(200);
    expect(await covered()).toEqual({ design: "tinta" });
    const script = Buffer.from("<svg onload='x()'/>").toString("base64");
    expect((await put(owner, { image: script })).status).toBe(422);
    const picture = Buffer.concat([
      Buffer.from("89504e470d0a1a0a", "hex"),
      Buffer.alloc(40),
    ]);
    expect(
      (await put(owner, { image: picture.toString("base64") })).status,
    ).toBe(200);
    expect((await covered()).image).toMatch(/^\d+$/u);
    const seen = (who: typeof owner) =>
      app.inject({ url: cover, headers: { cookie: who.cookie } });
    const shown = await seen(owner);
    expect(shown.headers["content-type"]).toBe("image/png");
    expect(shown.rawPayload.equals(picture)).toBe(true);
    expect((await seen(outsider)).statusCode).toBe(404);
    expect((await put(owner, { design: null })).status).toBe(200);
    expect(await covered()).toBeNull();
  });
});
