import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { Postgres, grantVaultMembership } from "@akp/postgres";
import { signInPerson } from "./support/person-web-session.js";

/**
 * What each role may do in its knowledge base, tried over HTTP by a signed-in
 * person of that role. The console hides what a role cannot do; this is the
 * check that holds when it does not.
 */
const spaceId = "00000000-0000-0000-0000-000000000003";
const vaultId = randomUUID();
const otherVaultId = randomUUID();
const sourceId = randomUUID();
const findingId = randomUUID();
const ROLES = [
  "VIEWER",
  "CONTRIBUTOR",
  "CURATOR",
  "REVIEWER",
  "ARCHITECT",
  "ADMIN",
] as const;
type Role = (typeof ROLES)[number];

let app: FastifyInstance;
let db: Postgres;
let managedRepository = "";
const previousManagedRepository = process.env.AKP_MANAGED_REPO;
const people = new Map<Role, { id: string; headers: Record<string, string> }>();

beforeAll(async () => {
  if (!process.env.DATABASE_URL)
    throw new Error("DATABASE_URL is required for integration tests.");
  process.env.NODE_ENV = "test";
  managedRepository = await mkdtemp(path.join(tmpdir(), "akp-roles-"));
  process.env.AKP_MANAGED_REPO = managedRepository;
  db = new Postgres(process.env.DATABASE_URL);
  for (const [id, name] of [
    [vaultId, "Roles vault"],
    [otherVaultId, "Someone else's vault"],
  ] as const)
    await db.pool.query(
      `insert into vaults(id,space_id,canonical_path,name,read_only,
         current_revision,vault_key,local_path,visibility,enabled)
       values($1,$2,$3,$4,true,'roles:r1',$5,$3,'PRIVATE',true)`,
      [id, spaceId, `/tmp/roles-${id}`, name, `roles-${id.slice(0, 8)}`],
    );
  await db.pool.query(
    `insert into sources(id,space_id,vault_id,title,source_uri,media_type,sha256,
                         byte_size,object_key,metadata,model_residency,status)
     values($1,$2,$3,'Role check',$4,'text/plain',$5,1,$4,'{}'::jsonb,'EXTERNAL_ALLOWED','STAGED')`,
    [
      sourceId,
      spaceId,
      vaultId,
      `akp-upload:${sourceId}`,
      sourceId.replaceAll("-", "").padEnd(64, "0"),
    ],
  );
  const runId = randomUUID();
  await db.pool.query(
    `insert into assurance_runs(id,space_id,vault_id,trigger,detectors,status,
                                idempotency_key,completed_at,result_summary)
     values($1,$2,$3,'MANUAL',array['FRESHNESS'],'COMPLETED',$4,now(),'{}'::jsonb)`,
    [runId, spaceId, vaultId, `roles-${runId}`],
  );
  await db.pool.query(
    `insert into assurance_findings(id,run_id,space_id,vault_id,detector,
       detector_version,severity,finding_key,subject_kind,subject_id,code,summary,
       evidence_refs,metadata,status,category,scope_id,target_ids,support_set_ids,
       first_seen_at,last_seen_at,proposed_action,revision_set)
     values($1,$2,$3,$4,'FRESHNESS','1.0.0','LOW',$5,'DOCUMENT',$6,'ROLE_CHECK',
       'Role check','[]'::jsonb,'{}'::jsonb,'OPEN','FRESHNESS',$7,$8::jsonb,
       '[]'::jsonb,now(),now(),'None','{}'::jsonb)`,
    [
      findingId,
      runId,
      spaceId,
      vaultId,
      findingId.replaceAll("-", "").padEnd(64, "0"),
      sourceId,
      vaultId,
      JSON.stringify([sourceId]),
    ],
  );
  app = (await import("../src/server.js")).buildServer();
  await app.ready();
  for (const role of ROLES) {
    const id = randomUUID();
    const email = `${id}@example.test`;
    await db.pool.query(
      "insert into users(id,email,display_name) values($1,$2,$3)",
      [id, email, `Person ${role}`],
    );
    await db.pool.query(
      "insert into memberships(user_id,space_id,role,path_prefix) values($1,$2,$3,null)",
      [id, spaceId, role],
    );
    await grantVaultMembership(db, {
      userId: id,
      vaultId,
      role,
      pathPrefix: null,
    });
    people.set(role, { id, headers: await signInPerson(app, email) });
  }
  // Six local passwords are hashed on purpose slowly.
}, 120_000);

afterAll(async () => {
  if (app) await app.close();
  if (previousManagedRepository === undefined)
    delete process.env.AKP_MANAGED_REPO;
  else process.env.AKP_MANAGED_REPO = previousManagedRepository;
  if (managedRepository)
    await rm(managedRepository, { recursive: true, force: true });
  if (db) {
    await db.pool.query("update vaults set enabled=false where id=any($1)", [
      [vaultId, otherVaultId],
    ]);
    await db.close();
  }
});

/** A refusal is 401, 403 or 404; anything else got past the role check. */
const refused = (status: number) => [401, 403, 404].includes(status);

const propose = (vault: string) => ({
  method: "POST" as const,
  url: "/v1/proposals",
  payload: {
    spaceId,
    vaultId: vault,
    summary: "Role check",
    changes: [
      {
        path: `rules/role-${randomUUID().slice(0, 8)}.md`,
        reason: "Role check",
        content:
          "---\nid: ROLE-CHECK\ntype: rule\ntitle: Role check\nstatus: ACTIVE\nknowledge_layer: rules\n---\n\n# Role check\n\nA proposal made to check what each role may do here.\n",
      },
    ],
  },
});

const ACTIONS: Array<{
  name: string;
  allowed: readonly Role[];
  request: () => {
    method: "GET" | "POST" | "PUT";
    url: string;
    payload?: Record<string, unknown>;
  };
}> = [
  {
    name: "read the documents of the base",
    allowed: ROLES,
    request: () => ({ method: "GET", url: `/v1/vaults/${vaultId}/documents` }),
  },
  {
    name: "propose knowledge",
    allowed: ["CONTRIBUTOR", "CURATOR", "ARCHITECT", "ADMIN"],
    request: () => propose(vaultId),
  },
  {
    name: "retire a source",
    allowed: ["CURATOR", "REVIEWER", "ARCHITECT", "ADMIN"],
    request: () => ({
      method: "POST",
      url: `/v1/sources/${sourceId}/retire`,
      payload: { reason: "Role check" },
    }),
  },
  {
    name: "look after a quality finding",
    allowed: ["CURATOR", "REVIEWER", "ARCHITECT", "ADMIN"],
    request: () => ({
      method: "POST",
      url: `/v1/assurance/findings/${findingId}/status`,
      payload: { status: "ACKNOWLEDGED" },
    }),
  },
  {
    name: "confirm what kind of source it is",
    allowed: ["CURATOR", "REVIEWER", "ARCHITECT", "ADMIN"],
    request: () => ({
      method: "POST",
      url: `/v1/sources/${sourceId}/classification-decision`,
      payload: { kinds: [], note: "Role check" },
    }),
  },
  {
    name: "change team policies",
    allowed: ["ADMIN"],
    request: () => ({
      method: "PUT",
      url: "/v1/team-policies",
      payload: {
        spaceId,
        vaultId,
        action: "REVIEW_SELF_APPROVAL",
        decision: "DENY",
      },
    }),
  },
  {
    name: "choose a member's access",
    allowed: ["ADMIN"],
    request: () => ({
      method: "POST",
      url: `/v1/operator/team/vaults/${vaultId}/members/${people.get("VIEWER")!.id}/access`,
      payload: { role: "VIEWER" },
    }),
  },
];

describe("what each role may do", () => {
  for (const { name, allowed, request } of ACTIONS)
    it(`${name}: ${allowed.length === ROLES.length ? "everyone" : allowed.join(", ")}`, async () => {
      const passed: Role[] = [];
      for (const role of ROLES) {
        const response = await app.inject({
          ...request(),
          headers: people.get(role)!.headers,
        });
        expect(response.statusCode, `${role}: ${response.body}`).toBeLessThan(
          500,
        );
        if (!refused(response.statusCode)) {
          // Past the role check it must also work, not fail on its data.
          expect(response.statusCode, `${role}: ${response.body}`).toBeLessThan(
            300,
          );
          passed.push(role);
        }
      }
      expect(passed).toEqual([...allowed]);
    });

  it("decide a review: those who review, and nobody else", async () => {
    const created = await app.inject({
      ...propose(vaultId),
      headers: people.get("CONTRIBUTOR")!.headers,
    });
    const { reviewId } = created.json<{ reviewId: string }>();
    const passed: Role[] = [];
    for (const role of ROLES) {
      const response = await app.inject({
        method: "POST",
        url: `/v1/reviews/${reviewId}/decision`,
        // Too short a reason: a reviewer is told so, the rest never get there.
        payload: { decision: "REJECT", reason: "" },
        headers: people.get(role)!.headers,
      });
      expect(response.statusCode, response.body).toBeGreaterThanOrEqual(400);
      if (!refused(response.statusCode)) passed.push(role);
    }
    expect(passed).toEqual(["REVIEWER", "ARCHITECT", "ADMIN"]);
  });

  it("gives nothing in a base the person was not added to", async () => {
    for (const role of ROLES) {
      const { headers } = people.get(role)!;
      const read = await app.inject({
        method: "GET",
        url: `/v1/vaults/${otherVaultId}/documents`,
        headers,
      });
      const write = await app.inject({ ...propose(otherVaultId), headers });
      expect([
        role,
        refused(read.statusCode),
        refused(write.statusCode),
      ]).toEqual([role, true, true]);
    }
    const list = await app.inject({
      method: "GET",
      url: "/v1/vaults",
      headers: people.get("ADMIN")!.headers,
    });
    expect(list.body).toContain(vaultId);
    expect(list.body).not.toContain(otherVaultId);
  });

  it("follows a change of role on the very next request", async () => {
    const curator = people.get("CURATOR")!;
    const change = await app.inject({
      method: "POST",
      url: `/v1/operator/team/vaults/${vaultId}/members/${curator.id}/access`,
      payload: { role: "VIEWER" },
      headers: people.get("ADMIN")!.headers,
    });
    expect(change.statusCode, change.body).toBe(200);
    const response = await app.inject({
      ...propose(vaultId),
      headers: curator.headers,
    });
    expect(refused(response.statusCode)).toBe(true);
  });
});
