import { createHash, randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { CodeMap } from "@akp/code-map/server";
import { projectCodeGraphIdentity } from "@akp/contracts";
import { Postgres, grantVaultMembership, saveCodeMap } from "@akp/postgres";

const spaceId = "00000000-0000-0000-0000-000000000003";
const vaultId = randomUUID();
const actorId = randomUUID();
const token = `project-code-${randomUUID()}`;
const tokenHash = createHash("sha256").update(token).digest("hex");
const headers = { authorization: `Bearer ${token}` };
const slug = "payments-project";
const commit = "c".repeat(40);
const documentPath = "rules/entry.md";
const identity = projectCodeGraphIdentity(vaultId, slug);
let app: FastifyInstance;
let db: Postgres;
let projectId = "";

const file = (path: string): CodeMap["files"][number] => ({
  path,
  module: ".",
  language: "TypeScript",
  lines: 9,
  test: false,
  hash: "a",
  libraries: [],
  rank: 1,
});
const symbol = (path: string, name: string): CodeMap["symbols"][number] => ({
  id: `${path}#${name}`,
  file: path,
  name,
  kind: "function",
  line: 1,
  end: 3,
  exported: true,
  hash: "a",
  rank: 1,
});
const map: CodeMap = {
  version: 1,
  repository: slug,
  commit,
  dirty: false,
  languages: [{ name: "TypeScript", files: 2, lines: 18, reading: "types" }],
  technologies: [],
  modules: [
    {
      id: ".",
      name: slug,
      kind: "folder",
      files: 2,
      lines: 18,
      languages: ["TypeScript"],
      technologies: [],
      dependsOn: [],
    },
  ],
  files: [file("index.ts"), file("helper.ts")],
  symbols: [symbol("index.ts", "projectEntry"), symbol("helper.ts", "helper")],
  edges: [
    {
      from: "index.ts#projectEntry",
      to: "helper.ts#helper",
      kind: "calls",
      lines: [2],
    },
  ],
  gaps: [],
};

const ask = (url: "/v1/search" | "/v1/context", payload: object) =>
  app.inject({
    method: "POST",
    url,
    headers,
    payload: { spaceId, vaultId, ...payload },
  });
const codeQuestion = {
  query: "What does projectEntry call?",
  intent: "PROJECT_CODE",
  mode: "PROJECT_CODE",
};

beforeAll(async () => {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required for integration tests.");
  }
  process.env.NODE_ENV = "test";
  db = new Postgres(process.env.DATABASE_URL);
  await db.pool.query(
    `insert into vaults(
       id,space_id,canonical_path,name,read_only,current_revision,vault_key,
       local_path,visibility,enabled
     ) values($1,$2,$3,$4,true,$5,$6,$3,'PRIVATE',true)`,
    [
      vaultId,
      spaceId,
      `/tmp/project-code-${vaultId}`,
      "Project Code Graph API vault",
      commit,
      `project-code-${vaultId.slice(0, 8)}`,
    ],
  );
  await db.pool.query(
    "insert into users(id,email,display_name) values($1,$2,'Project Code Actor')",
    [actorId, `${actorId}@example.test`],
  );
  await db.pool.query(
    "insert into memberships(user_id,space_id,role,path_prefix) values($1,$2,'CONTRIBUTOR',null)",
    [actorId, spaceId],
  );
  await grantVaultMembership(db, {
    userId: actorId,
    vaultId,
    role: "CONTRIBUTOR",
    pathPrefix: null,
    permissions: ["knowledge:read", "source:read"],
  });
  await db.pool.query(
    "insert into api_tokens(user_id,token_hash,label,scopes) values($1,$2,'project code actor',$3::jsonb)",
    [
      actorId,
      tokenHash,
      JSON.stringify({
        spaces: [
          {
            spaceId,
            pathPrefix: null,
            permissions: ["knowledge:read", "source:read"],
          },
        ],
      }),
    ],
  );

  const body = "Every payment starts in `projectEntry`, never in the helper.";
  await db.pool.query(
    `insert into knowledge_documents(
       space_id,vault_id,path,external_id,title,type,lifecycle,trust_tier,
       current_revision,body_cache,frontmatter,aliases,layer,content_hash,
       token_estimate,raw_links
     ) values($1,$2,$3,$4,'Where a payment starts','rule','ACTIVE',
              'HUMAN_REVIEWED',$5,$6,'{}'::jsonb,'{}','rules',$7,16,'[]'::jsonb)`,
    [
      spaceId,
      vaultId,
      documentPath,
      `RULE-${vaultId.slice(0, 8)}`,
      commit,
      body,
      createHash("sha256").update(body).digest("hex"),
    ],
  );
  const content = JSON.stringify(map);
  projectId = (
    await saveCodeMap(db, {
      spaceId,
      vaultId,
      slug,
      commit,
      dirty: false,
      contentHash: createHash("sha256").update(content).digest("hex"),
      content: gzipSync(content),
      files: map.files.length,
      symbols: map.symbols.length,
      principalId: null,
      graph: identity,
    })
  ).projectId;

  const module = await import("../src/server.js");
  app = module.buildServer();
});

afterAll(async () => {
  if (app) await app.close();
  if (db) {
    await db.pool.query("delete from projects where vault_id=$1", [vaultId]);
    await db.pool.query("delete from api_tokens where token_hash=$1", [
      tokenHash,
    ]);
    await db.pool.query(
      "delete from memberships where user_id=$1 and space_id=$2",
      [actorId, spaceId],
    );
    await db.pool.query("update vaults set enabled=false where id=$1", [
      vaultId,
    ]);
    await db.close();
  }
});

describe("the code of a project in search and context", () => {
  it("brings the documents that name the code, with what the map says of it", async () => {
    const response = await ask("/v1/context", {
      ...codeQuestion,
      projectId,
      maxTokens: 4096,
    });
    expect(response.statusCode, response.body).toBe(200);
    const packet = response.json() as {
      searchedChannels: string[];
      indexRevisions: Record<string, string | null>;
      retrievalConfiguration: Record<string, unknown>;
      sections: Array<{
        selectionReason: string;
        sourceOrEvidenceIds: string[];
      }>;
    };
    expect(packet.searchedChannels).toContain("code");
    expect(packet.indexRevisions.codeGraph).toEqual(expect.any(String));
    expect(packet.retrievalConfiguration).toMatchObject({
      codeGraph: { projectId, available: true, sourceRevision: commit },
    });
    expect(packet.sections).toContainEqual(
      expect.objectContaining({
        selectionReason: expect.stringContaining(
          "code:path projectEntry --calls--> helper",
        ),
        sourceOrEvidenceIds: expect.arrayContaining([
          `code:${identity.repository}@${commit}:index.ts:1#projectEntry`,
          `code:${identity.repository}@${commit}:helper.ts:1#helper`,
        ]),
      }),
    );
  });

  it("answers an unknown projectId with 404 for document and code questions", async () => {
    const unknownProjectId = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a";
    const requests = [
      {
        url: "/v1/search",
        payload: {
          query: "What is the retention period for audit records?",
          projectId: unknownProjectId,
          spaceId,
          vaultId,
        },
      },
      {
        url: "/v1/search",
        payload: {
          ...codeQuestion,
          projectId: unknownProjectId,
          spaceId,
          vaultId,
        },
      },
      {
        url: "/v1/context",
        payload: {
          query: "What is the retention period for audit records?",
          projectId: unknownProjectId,
          spaceId,
          vaultId,
          maxTokens: 2048,
        },
      },
      {
        url: "/v1/context",
        payload: {
          ...codeQuestion,
          projectId: unknownProjectId,
          spaceId,
          vaultId,
          maxTokens: 2048,
        },
      },
    ];
    for (const request of requests) {
      const response = await app.inject({
        method: "POST",
        url: request.url,
        headers,
        payload: request.payload,
      });
      expect(response.statusCode, `${request.url} ${response.body}`).toBe(404);
      expect(response.json()).toMatchObject({
        code: "PROJECT_CODE_NOT_FOUND_OR_UNAUTHORIZED",
      });
    }
  });

  it("keeps dependency rationale conceptual when intent and PROJECT_CODE mode are not requested", async () => {
    expect(projectId).not.toBe("");

    const response = await app.inject({
      method: "POST",
      url: "/v1/context",
      headers,
      payload: {
        query:
          "Why should code dependencies point toward domain abstractions instead of framework details?",
        projectId,
        spaceId,
        vaultId,
        maxTokens: 2048,
      },
    });

    expect(response.statusCode, response.body).toBe(200);
    const packet = response.json() as {
      intent: string;
      searchedChannels: string[];
    };
    expect(packet.intent).toBe("CONCEPTUAL");
    expect(packet.searchedChannels).not.toContain("code");
  });
});
