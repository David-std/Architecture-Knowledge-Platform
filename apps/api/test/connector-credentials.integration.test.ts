import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { connectorCredentials, Postgres } from "@akp/postgres";
import {
  callApi,
  createAccount,
  signInAtConsole,
  type ConsoleSession,
} from "./console-session.js";

const describeDb = process.env.DATABASE_URL ? describe : describe.skip;
const NAME = "AKP_TEST_SHARED_GITHUB_TOKEN";
const WRITE_NAME = "AKP_TEST_SHARED_GITHUB_WRITE_TOKEN";

// The server variables hold the tokens of whoever runs the server. The
// administrator of any organization of it can write their names.
describeDb("tokens of the server used by connectors", () => {
  const run = randomUUID().slice(0, 8);
  const password = "correct horse battery staple";
  let db: Postgres;
  let app: FastifyInstance;
  let admin: ConsoleSession;
  let organization: { id: string; slug: string };
  let space: { id: string; slug: string };
  let vaultId: string;

  const allow = (value?: string) => {
    if (value === undefined) delete process.env.AKP_CONNECTOR_CREDENTIALS;
    else process.env.AKP_CONNECTOR_CREDENTIALS = value;
  };
  const register = () =>
    callApi(app, admin, "POST", "/v1/source-connectors/providers", {
      spaceId: space.id,
      vaultId,
      connectorKey: "shared-token",
      provider: "github",
      credentialRef: NAME,
      repositories: ["acme/app"],
    });
  const opened = async () =>
    (await connectorCredentials(db, space.id, [NAME]))[NAME];

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env[NAME] = "ghp_of-the-operator";
    process.env[WRITE_NAME] = "ghp_of-the-operator-too";
    db = new Postgres(process.env.DATABASE_URL!);
    const { buildServer } = await import("../src/server.js");
    app = buildServer();
    const person = async (name: string) => {
      const email = `${name}-${run}@example.test`;
      const id = await createAccount(db, { email, name, password });
      await db.pool.query(
        `insert into organization_memberships(organization_id,user_id,role)
         select id,$1,'OWNER' from organizations where slug='local'`,
        [id],
      );
      return signInAtConsole(app, { email, password });
    };
    admin = await person("ana");
    organization = (
      await callApi(app, admin, "POST", "/v1/organizations", {
        name: `Shared ${run}`,
      })
    ).body.organization;
    space = (
      await callApi(
        app,
        admin,
        "POST",
        `/v1/organizations/${organization.id}/spaces`,
        { name: "Course" },
      )
    ).body.space;
    vaultId = (
      await callApi(app, admin, "POST", `/v1/spaces/${space.id}/bases`, {
        name: `Notes ${run}`,
      })
    ).body.base.id;
  }, 120_000);

  afterAll(async () => {
    allow();
    delete process.env[NAME];
    delete process.env[WRITE_NAME];
    await app?.close();
    await db?.pool.end().catch(() => undefined);
  });

  it("are for nobody the operator did not name once organizations share it", async () => {
    allow();
    expect(await register()).toMatchObject({
      status: 403,
      body: { code: "CONNECTOR_CREDENTIAL_NOT_ALLOWED", refused: [NAME] },
    });
    allow(`${NAME}=local, ${NAME}=${organization.slug}/another, ${NAME}`);
    expect((await register()).status).toBe(403);
    expect(await opened()).toBeUndefined();
  });

  it("are for the organization or the space the operator names", async () => {
    for (const place of [
      organization.slug,
      `${organization.slug}/${space.slug}`,
      space.id,
      "*",
    ]) {
      allow(`OTHER=local ${NAME}=${place}`);
      expect(await opened(), place).toBe("ghp_of-the-operator");
    }
    const registered = await register();
    expect(registered.status).toBe(201);
    const write = () =>
      callApi(
        app,
        admin,
        "PUT",
        `/v1/source-connectors/${registered.body.id}/write-back`,
        { enabled: true, writeCredentialRef: WRITE_NAME },
      );
    expect(await write()).toMatchObject({
      status: 403,
      body: { refused: [WRITE_NAME] },
    });
    allow(`${NAME}=*,${WRITE_NAME}=${organization.id}`);
    expect((await write()).status).toBe(200);
  });

  it("stop working in a connection already made when the operator removes it", async () => {
    allow(`${NAME}=local`);
    expect(await opened()).toBeUndefined();
  });

  it("need no list while one organization has people", async () => {
    allow();
    const client = await db.pool.connect();
    try {
      await client.query("begin");
      await client.query(
        "delete from organization_memberships where organization_id<>$1",
        [organization.id],
      );
      const alone = { pool: client } as unknown as Postgres;
      const environment = await connectorCredentials(alone, space.id, [NAME]);
      expect(environment[NAME]).toBe("ghp_of-the-operator");
    } finally {
      await client.query("rollback");
      client.release();
    }
  });
});
