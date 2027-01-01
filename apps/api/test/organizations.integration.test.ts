import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { Postgres, hashPassword } from "@akp/postgres";

const seedAdminId = "00000000-0000-0000-0000-000000000002";
const run = randomUUID().slice(0, 8);
const mail = (name: string) => `${name}-${run}@example.test`;
const password = `correct horse ${run}`;

let db: Postgres;
let app: FastifyInstance;

/** Someone at the console: their cookies and CSRF token. */
interface Session {
  cookie: string;
  csrf: string;
}

async function signIn(email: string): Promise<Session> {
  const response = await app.inject({
    method: "POST",
    url: "/v1/auth/sign-in/password",
    payload: { email, password },
  });
  expect(response.statusCode, response.body).toBe(201);
  const cookies = [response.headers["set-cookie"]].flat().map(String);
  const value = (name: string) =>
    cookies
      .find((cookie) => cookie.startsWith(`${name}=`))!
      .split(";")[0]!
      .slice(name.length + 1);
  return {
    cookie: `akp_session=${value("akp_session")}`,
    csrf: decodeURIComponent(value("akp_csrf")),
  };
}

async function call(
  session: Session | null,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  payload?: object,
) {
  const response = await app.inject({
    method,
    url,
    ...(payload ? { payload } : {}),
    headers: session
      ? { cookie: session.cookie, "x-csrf-token": session.csrf }
      : {},
  });
  return { status: response.statusCode, body: response.json() };
}

async function account(name: string): Promise<string> {
  const result = await db.pool.query<{ id: string }>(
    `insert into users(email,display_name,password_hash,password_updated_at)
     values($1,$2,$3,now()) returning id`,
    [mail(name), name, await hashPassword(password)],
  );
  return result.rows[0]!.id;
}

/** Invites an e-mail to a space and returns the token of the link. */
async function invite(
  session: Session,
  spaceId: string,
  name: string,
  extra: object = {},
): Promise<string> {
  const invited = await call(session, "POST", "/v1/invitations", {
    spaceId,
    email: mail(name),
    ...extra,
  });
  expect(invited.status, JSON.stringify(invited.body)).toBe(201);
  return invited.body.token;
}

let owner: Session;
let ownerId: string;
let organizationId: string;
let spaceId: string;
let baseId: string;

beforeAll(async () => {
  process.env.NODE_ENV = "test";
  db = new Postgres(process.env.DATABASE_URL!);
  const { buildServer } = await import("../src/server.js");
  app = buildServer();
  ownerId = await account("owner");
  // The first owner comes from the operator; from there on, from the console.
  await db.pool.query(
    `insert into organization_memberships(organization_id,user_id,role)
     select id,$1,'OWNER' from organizations where slug='local'`,
    [ownerId],
  );
  owner = await signIn(mail("owner"));
}, 60_000);

afterAll(async () => {
  await app?.close();
  await db?.pool.end().catch(() => undefined);
});

describe("organizations, spaces and people", () => {
  it("lets an owner start an organization, a space and an empty base", async () => {
    const organization = await call(owner, "POST", "/v1/organizations", {
      name: `Curso de Diseño ${run}`,
    });
    expect(organization.status).toBe(201);
    expect(organization.body.organization.slug).toBe(`curso-de-diseno-${run}`);
    organizationId = organization.body.organization.id;

    const space = await call(
      owner,
      "POST",
      `/v1/organizations/${organizationId}/spaces`,
      { name: "Proyecto final" },
    );
    expect(space.status).toBe(201);
    spaceId = space.body.space.id;

    // The session it was created with can already work in it.
    const base = await call(owner, "POST", `/v1/spaces/${spaceId}/bases`, {
      name: `Apuntes ${run}`,
    });
    expect(base.status, JSON.stringify(base.body)).toBe(201);
    baseId = base.body.base.id;
    const stored = await db.pool.query(
      "select managed_root from vaults where id=$1",
      [baseId],
    );
    expect(stored.rows[0].managed_root).toBe(`bases/${baseId}`);
    const vaults = await call(owner, "GET", "/v1/vaults");
    expect(vaults.body.vaults.map((vault: { id: string }) => vault.id)).toEqual(
      [baseId],
    );
  });

  it("refuses a second base with a key that is taken", async () => {
    const again = await call(owner, "POST", `/v1/spaces/${spaceId}/bases`, {
      name: "Otra",
      key: `apuntes-${run}`,
    });
    expect(again).toMatchObject({
      status: 409,
      body: { code: "VAULT_KEY_CONFLICT" },
    });
  });

  it("publishes the same path in two bases without mixing them", async () => {
    const second = await call(owner, "POST", `/v1/spaces/${spaceId}/bases`, {
      name: `Decisiones ${run}`,
    });
    const path = `20-knowledge/rules/reintentos-${run}.md`;
    const publish = async (vaultId: string, text: string) => {
      const proposed = await call(owner, "POST", "/v1/proposals", {
        spaceId,
        vaultId,
        summary: text,
        changes: [
          {
            path,
            content: [
              "---",
              `id: RULE-${run.toUpperCase()}`,
              "type: rule",
              "title: Reintentos",
              "status: ACTIVE",
              "knowledge_layer: rules",
              "---",
              "",
              "# Reintentos",
              "",
              `${text} Se aplica a todas las entregas que un receptor no acepta.`,
              "",
            ].join("\n"),
          },
        ],
      });
      expect(proposed.status, JSON.stringify(proposed.body)).toBe(201);
      const review = await call(
        owner,
        "GET",
        `/v1/reviews/${proposed.body.reviewId}`,
      );
      const decided = await call(
        owner,
        "POST",
        `/v1/reviews/${proposed.body.reviewId}/decision`,
        { decision: "APPROVE", reason: "Comprobado" },
      );
      expect(decided.status, JSON.stringify(decided.body)).toBe(200);
      return review.body;
    };
    await publish(baseId, "Cinco intentos en la primera base.");
    const other = await publish(
      second.body.base.id,
      "Tres intentos en la segunda base.",
    );
    // For the second base it is a new document, and its reader sees no trace
    // of the first one's text or folder.
    expect(other.impact_manifest.proposedChanges).toMatchObject([
      { path, operation: "CREATE" },
    ]);
    expect(other.diff).toContain("Tres intentos");
    expect(other.diff).toContain(`+++ b/${path}`);
    expect(other.diff).not.toMatch(/Cinco intentos|bases\//u);
  });

  it("brings in a new person through a link that works once", async () => {
    const token = await invite(owner, spaceId, "ana", { role: "CONTRIBUTOR" });
    const preview = await call(null, "POST", "/v1/invitations/preview", {
      token,
    });
    expect(preview).toMatchObject({
      status: 200,
      body: {
        email: mail("ana"),
        space: "Proyecto final",
        accountExists: false,
      },
    });

    const weak = await call(null, "POST", "/v1/invitations/accept", {
      token,
      displayName: "Ana",
      password: "short",
    });
    expect(weak).toMatchObject({
      status: 422,
      body: { code: "PASSWORD_NOT_ACCEPTED" },
    });

    const accept = () =>
      call(null, "POST", "/v1/invitations/accept", {
        token,
        displayName: "Ana",
        password,
      });
    expect((await accept()).status).toBe(201);
    expect(await accept()).toMatchObject({
      status: 404,
      body: { code: "INVITATION_NOT_VALID" },
    });

    const ana = await signIn(mail("ana"));
    const seen = await call(ana, "GET", "/v1/organizations");
    expect(seen.body).toMatchObject({
      mayCreate: false,
      organizations: [
        { id: organizationId, role: "MEMBER", spaces: [{ id: spaceId }] },
      ],
    });
    // A member neither runs the organization nor administers the space.
    for (const [method, url, body, status] of [
      ["POST", "/v1/organizations", { name: "Mía" }, 403],
      [
        "POST",
        `/v1/organizations/${organizationId}/spaces`,
        { name: "x" },
        403,
      ],
      ["GET", `/v1/organizations/${organizationId}/members`, undefined, 403],
      ["POST", `/v1/spaces/${spaceId}/bases`, { name: "x" }, 404],
      ["POST", "/v1/invitations", { spaceId, email: mail("friend") }, 404],
    ] as const)
      expect((await call(ana, method, url, body)).status, url).toBe(status);
  });

  it("shows nothing of an organization to someone outside it", async () => {
    await account("stranger");
    const stranger = await signIn(mail("stranger"));
    expect((await call(stranger, "GET", "/v1/organizations")).body).toEqual({
      organizations: [],
      mayCreate: false,
    });
    for (const [method, url, body] of [
      ["PATCH", `/v1/organizations/${organizationId}`, { name: "x" }],
      ["GET", `/v1/organizations/${organizationId}/members`, undefined],
      ["DELETE", `/v1/organizations/${organizationId}/members/${ownerId}`],
      ["POST", `/v1/spaces/${spaceId}/bases`, { name: "x" }],
      ["DELETE", `/v1/spaces/${spaceId}/members/${ownerId}`],
    ] as const)
      expect((await call(stranger, method, url, body)).status, url).toBe(404);
  });

  it("gives who runs an organization no access to a space they are not in", async () => {
    const token = await invite(owner, spaceId, "manager");
    await call(null, "POST", "/v1/invitations/accept", {
      token,
      displayName: "Manager",
      password,
    });
    const manager = await signIn(mail("manager"));
    const { rows } = await db.pool.query(
      "select id from users where email=$1",
      [mail("manager")],
    );
    const managerId = rows[0].id;
    await call(
      owner,
      "PUT",
      `/v1/organizations/${organizationId}/members/${managerId}`,
      { role: "ADMIN" },
    );
    const secret = await call(
      owner,
      "POST",
      `/v1/organizations/${organizationId}/spaces`,
      { name: "Notas del docente", visibility: "PRIVATE" },
    );
    const secretId = secret.body.space.id;
    // They see that it exists, and that is all.
    const seen = await call(manager, "GET", "/v1/organizations");
    const listed = seen.body.organizations[0].spaces.find(
      (space: { id: string }) => space.id === secretId,
    );
    expect(listed).toMatchObject({ roles: [], bases: 0 });
    expect(
      (
        await call(manager, "POST", "/v1/invitations", {
          spaceId: secretId,
          email: mail("manager"),
        })
      ).status,
    ).toBe(404);
    // An administrator does not remove an owner either.
    expect(
      (
        await call(
          manager,
          "DELETE",
          `/v1/organizations/${organizationId}/members/${ownerId}`,
        )
      ).status,
    ).toBe(403);
  });

  it("never takes over an account that exists through a link", async () => {
    await account("carla");
    const token = await invite(owner, spaceId, "carla");
    const preview = await call(null, "POST", "/v1/invitations/preview", {
      token,
    });
    expect(preview.body.accountExists).toBe(true);
    expect(
      await call(null, "POST", "/v1/invitations/accept", {
        token,
        displayName: "Intruder",
        password: "another long password",
      }),
    ).toMatchObject({
      status: 409,
      body: { code: "INVITATION_SIGN_IN_REQUIRED" },
    });
    expect(
      await call(owner, "POST", "/v1/invitations/accept-signed-in", { token }),
    ).toMatchObject({
      status: 403,
      body: { code: "INVITATION_FOR_ANOTHER_ACCOUNT" },
    });
    const carla = await signIn(mail("carla"));
    const accepted = await call(
      carla,
      "POST",
      "/v1/invitations/accept-signed-in",
      { token },
    );
    expect(accepted.status).toBe(200);
    // Without signing in again, she can already read the base.
    const vaults = await call(carla, "GET", "/v1/vaults");
    expect(vaults.body.vaults).toHaveLength(2);
  });

  it("does not hand a password-less account of another organization to a link", async () => {
    await db.pool.query(
      "insert into users(email,display_name) values($1,'Pending')",
      [mail("pending")],
    );
    await db.pool.query(
      `insert into memberships(user_id,space_id,role)
       select id,'00000000-0000-0000-0000-000000000003','VIEWER' from users where email=$1`,
      [mail("pending")],
    );
    const token = await invite(owner, spaceId, "pending");
    expect(
      (
        await call(null, "POST", "/v1/invitations/accept", {
          token,
          displayName: "Intruder",
          password,
        })
      ).body.code,
    ).toBe("INVITATION_SIGN_IN_REQUIRED");
  });

  it("does not keep the link, even for a request that can be repeated", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/v1/invitations",
      headers: {
        cookie: owner.cookie,
        "x-csrf-token": owner.csrf,
        "idempotency-key": `invitation-${run}`,
      },
      payload: { spaceId, email: mail("repeated") },
    });
    expect(response.statusCode).toBe(201);
    const { token } = response.json();
    const kept = await db.pool.query(
      `select count(*)::int total from (
         select to_jsonb(i)::text entry from idempotency_records i
         union all select to_jsonb(a)::text from audit_events a
         union all select to_jsonb(v)::text from invitations v
       ) entries where position($1 in entry)>0`,
      [token],
    );
    expect(kept.rows[0].total).toBe(0);
  });

  it("stops a link that was withdrawn, replaced or is out of date", async () => {
    const replaced = await invite(owner, spaceId, "late");
    const current = await invite(owner, spaceId, "late");
    const list = await call(owner, "GET", "/v1/invitations");
    const open = list.body.invitations.find(
      (entry: { email: string; state: string }) =>
        entry.email === mail("late") && entry.state === "PENDING",
    );
    expect(JSON.stringify(list.body)).not.toContain(current);
    const valid = async (token: string) =>
      (await call(null, "POST", "/v1/invitations/preview", { token })).status;
    expect(await valid(replaced)).toBe(404);
    expect(await valid(current)).toBe(200);
    await db.pool.query(
      "update invitations set expires_at=now()-interval '1 minute' where id=$1",
      [open.id],
    );
    expect(await valid(current)).toBe(404);
    const withdrawn = await invite(owner, spaceId, "late");
    const again = (
      await call(owner, "GET", "/v1/invitations")
    ).body.invitations.find(
      (entry: { email: string; state: string }) =>
        entry.email === mail("late") && entry.state === "PENDING",
    );
    expect(
      (await call(owner, "DELETE", `/v1/invitations/${again.id}`)).status,
    ).toBe(200);
    expect(await valid(withdrawn)).toBe(404);
  });

  it("keeps at least one owner, and lets a person go for good", async () => {
    const role = `/v1/organizations/${organizationId}/members/${ownerId}`;
    expect((await call(owner, "PUT", role, { role: "MEMBER" })).body.code).toBe(
      "ORGANIZATION_LAST_OWNER",
    );
    expect((await call(owner, "DELETE", role)).body.code).toBe(
      "ORGANIZATION_LAST_OWNER",
    );
    const ana = await signIn(mail("ana"));
    const members = await call(
      owner,
      "GET",
      `/v1/organizations/${organizationId}/members`,
    );
    const anaId = members.body.members.find(
      (member: { email: string }) => member.email === mail("ana"),
    ).userId;
    expect((await call(ana, "GET", "/v1/vaults")).status).toBe(200);
    const removed = await call(
      owner,
      "DELETE",
      `/v1/organizations/${organizationId}/members/${anaId}`,
    );
    expect(removed.status).toBe(200);
    // At once, with the session she had open.
    expect((await call(ana, "GET", "/v1/vaults")).status).toBe(403);
    expect((await call(ana, "GET", "/v1/organizations")).body).toMatchObject({
      organizations: [],
    });
  });

  it("changes a role in a space at once, but not one's own", async () => {
    const { rows } = await db.pool.query(
      "select id from users where email=$1",
      [mail("carla")],
    );
    const url = `/v1/spaces/${spaceId}/members/${rows[0].id}`;
    const carla = await signIn(mail("carla"));
    expect((await call(owner, "PUT", url, { role: "ADMIN" })).status).toBe(200);
    // Also in the session that was already open, and the console is told.
    const { actor } = (await call(carla, "GET", "/v1/operator/me")).body;
    expect(actor.memberships).toContainEqual(
      expect.objectContaining({
        spaceId,
        role: "ADMIN",
        permissions: expect.arrayContaining(["admin", "knowledge:review"]),
      }),
    );
    expect((await call(carla, "GET", "/v1/invitations")).status).toBe(200);
    expect((await call(owner, "PUT", url, { role: "VIEWER" })).status).toBe(
      200,
    );
    expect(
      (await call(carla, "POST", `/v1/spaces/${spaceId}/bases`, { name: "x" }))
        .status,
    ).toBe(404);
    expect((await call(carla, "GET", "/v1/vaults")).status).toBe(200);
    expect(
      (
        await call(owner, "PUT", `/v1/spaces/${spaceId}/members/${ownerId}`, {
          role: "VIEWER",
        })
      ).body.code,
    ).toBe("SPACE_MEMBER_SELF_CHANGE_DENIED");
  });

  it("lets who forgot their password choose another, with a link for once", async () => {
    const forgetful = await account("forgetful");
    const passerBy = await account("passer-by");
    const link = (session: Session, userId: string) =>
      call(
        session,
        "POST",
        `/v1/organizations/${organizationId}/members/${userId}/password-link`,
        {},
      );
    // Of nobody here, of the owner, nor by who does not run it.
    expect((await link(owner, passerBy)).status).toBe(409);
    expect((await link(owner, ownerId)).status).toBe(409);
    await db.pool.query(
      `insert into organization_memberships(organization_id,user_id,role)
       values($1,$2,'MEMBER')`,
      [organizationId, forgetful],
    );
    const before = await signIn(mail("forgetful"));
    expect((await link(before, ownerId)).status).toBe(403);
    const first = await link(owner, forgetful);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const again = await app.inject({
      method: "POST",
      url: `/v1/organizations/${organizationId}/members/${forgetful}/password-link`,
      headers: {
        cookie: owner.cookie,
        "x-csrf-token": owner.csrf,
        "idempotency-key": `password-link-${run}`,
      },
      payload: {},
    });
    const second: string = again.json().token;
    const open = (token: string) =>
      call(null, "POST", "/v1/auth/password-link/preview", { token });
    const use = (token: string, next: string) =>
      call(null, "POST", "/v1/auth/password-link", { token, password: next });
    // The new one took its place.
    expect((await open(first.body.token)).status).toBe(404);
    expect((await open(second)).body.email).toBe(mail("forgetful"));
    expect((await use(second, "short")).status).toBe(422);
    // Now of another organization too: it is no longer this owner's to give.
    const { rows } = await db.pool.query<{ id: string }>(
      "insert into organizations(slug,name) values($1,'Elsewhere') returning id",
      [`elsewhere-${run}`],
    );
    await db.pool.query(
      `insert into organization_memberships(organization_id,user_id,role)
       values($1,$2,'MEMBER')`,
      [rows[0]!.id, forgetful],
    );
    const next = `another horse ${run} battery`;
    expect((await use(second, next)).status).toBe(404);
    expect((await link(owner, forgetful)).status).toBe(409);
    await db.pool.query("delete from organizations where id=$1", [rows[0]!.id]);
    expect((await use(second, next)).status).toBe(200);
    expect((await use(second, next)).status).toBe(404);
    // What was open ends, and only the new password comes in.
    expect((await call(before, "GET", "/v1/auth/session")).status).toBe(401);
    const enter = (word: string) =>
      call(null, "POST", "/v1/auth/sign-in/password", {
        email: mail("forgetful"),
        password: word,
      });
    expect((await enter(password)).status).toBe(401);
    expect((await enter(next)).status).toBe(201);
    const kept = await db.pool.query<{ found: boolean }>(
      `select exists(select 1 from (
         select to_jsonb(i)::text entry from idempotency_records i
         union all select to_jsonb(a)::text from audit_events a
         union all select to_jsonb(l)::text from password_links l
       ) entries where position($1 in entry)>0) found`,
      [second],
    );
    expect(kept.rows[0]!.found).toBe(false);
  });

  it("puts a base away and brings it back, with nothing lost", async () => {
    const name = `Se archiva ${run}`;
    const made = await call(owner, "POST", `/v1/spaces/${spaceId}/bases`, {
      name,
    });
    const { id } = made.body.base;
    const bases = async () =>
      (await call(owner, "GET", "/v1/vaults")).body.vaults.map(
        (base: { id: string }) => base.id,
      );
    expect(await bases()).toContain(id);
    // Two with the same name could not be told apart.
    const again = await call(owner, "POST", `/v1/spaces/${spaceId}/bases`, {
      name: name.toUpperCase(),
    });
    expect(again.body.code).toBe("VAULT_NAME_TAKEN");
    const put = (archived: boolean) =>
      call(owner, "PATCH", `/v1/vaults/${id}`, { archived });
    expect((await put(true)).body.base.archived).toBe(true);
    expect(await bases()).not.toContain(id);
    // Whoever administers finds it to bring it back, and nobody else.
    const away = async (headers: typeof owner) =>
      (
        await call(headers, "GET", "/v1/organizations")
      ).body.organizations.flatMap(
        (each: { spaces: Array<{ archived: Array<{ id: string }> }> }) =>
          each.spaces.flatMap((space) => space.archived.map((base) => base.id)),
      );
    expect(await away(owner)).toContain(id);
    expect(
      (await call(owner, "GET", `/v1/history?vaultId=${id}`)).body.entries,
    ).toEqual([]);
    expect((await put(false)).body.base.archived).toBe(false);
    expect(await bases()).toContain(id);
    expect(await away(owner)).not.toContain(id);
  });

  it("does not let a person's API token manage people", async () => {
    const { createHash } = await import("node:crypto");
    const token = `organization-token-${run}`;
    await db.pool.query(
      `insert into api_tokens(user_id,token_hash,label,scopes)
       values($1,$2,'organizations',$3::jsonb)`,
      [
        ownerId,
        createHash("sha256").update(token).digest("hex"),
        JSON.stringify({
          spaces: [{ spaceId, pathPrefix: null, permissions: ["admin"] }],
        }),
      ],
    );
    const response = await app.inject({
      method: "POST",
      url: "/v1/invitations",
      headers: { authorization: `Bearer ${token}` },
      payload: { spaceId, email: mail("friend") },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().code).toBe("PERSON_TOKEN_GOVERNANCE_DENIED");
  });

  it("keeps who did what, under the right organization and without the link", async () => {
    const events = await db.pool.query(
      `select action,actor_id,metadata from audit_events
        where organization_id=$1 order by created_at`,
      [organizationId],
    );
    const actions = events.rows.map((row) => row.action);
    for (const action of [
      "organization.create",
      "space.create",
      "vault.register",
      "invitation.create",
      "invitation.accept",
      "organization.member.remove",
      "space.member.role",
    ])
      expect(actions).toContain(action);
    expect(events.rows.every((row) => row.actor_id)).toBe(true);
    expect(seedAdminId).not.toBe(ownerId);
  });
});
