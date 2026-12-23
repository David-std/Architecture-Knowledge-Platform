import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { createServer } from "node:http";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import pg from "pg";
import { AxeBuilder } from "@axe-core/playwright";
import { chromium, request as playwrightRequest } from "playwright";

const { Client } = pg;

const ROOT = process.cwd();
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://akp:akp@127.0.0.1:55432/akp";
const API_URL = process.env.AKP_API_URL ?? "http://127.0.0.1:8080";
const API_PORT = new URL(API_URL).port || "8080";
const ADMIN_WEB = "http://127.0.0.1:3100";
const READER_WEB = "http://127.0.0.1:3101";
const SPACE_ID = "00000000-0000-0000-0000-000000000003";
const ADMIN_ID = "00000000-0000-0000-0000-000000000002";
const ADMIN_TOKEN = process.env.AKP_API_TOKEN;
const MANAGED_REPO =
  process.env.AKP_MANAGED_REPO ?? "/tmp/akp-managed-knowledge";
const REPORT_DIR = path.join(ROOT, "reports", "ci", "browser-e2e");
// The raw store the compose stack runs (MinIO), for uploads from the Web.
const RAW_STORE_ENV = {
  AKP_RAW_ENDPOINT: process.env.AKP_RAW_ENDPOINT ?? "http://127.0.0.1:19000",
  AKP_RAW_ACCESS_KEY: process.env.AKP_RAW_ACCESS_KEY ?? "akp",
  AKP_RAW_SECRET_KEY:
    process.env.AKP_RAW_SECRET_KEY ?? "local-development-only-change-me",
  AKP_RAW_BUCKET: process.env.AKP_RAW_BUCKET ?? "akp-raw",
};

function databaseName(databaseUrl) {
  const pathname = new URL(databaseUrl).pathname.replace(/^\//u, "");
  return decodeURIComponent(pathname);
}

const browserDatabaseName = databaseName(DATABASE_URL);
const disposableDatabase = /(?:^|[_-])(test|e2e|ci)(?:$|[_-])/iu.test(
  browserDatabaseName,
);
if (
  !disposableDatabase &&
  process.env.AKP_BROWSER_E2E_ALLOW_UNSAFE_DATABASE !== "1"
) {
  throw new Error(
    "BROWSER_E2E_REQUIRES_DISPOSABLE_DATABASE: " +
      browserDatabaseName +
      ". Use a database name containing test/e2e/ci or set " +
      "AKP_BROWSER_E2E_ALLOW_UNSAFE_DATABASE=1 explicitly.",
  );
}

if (!ADMIN_TOKEN) {
  throw new Error("AKP_API_TOKEN is required for browser E2E.");
}

const sha256 = (value) =>
  createHash("sha256").update(String(value)).digest("hex");
const sha256Bytes = (bytes) => createHash("sha256").update(bytes).digest("hex");

const fixture = {
  vaultId: randomUUID(),
  vaultKey: "browser-e2e-" + randomUUID().slice(0, 8),
  readerId: randomUUID(),
  readerToken: "akp-browser-reader-" + randomUUID(),
  connectorId: randomUUID(),
  assuranceRunId: randomUUID(),
  assuranceFindingId: randomUUID(),
  projectionId: randomUUID(),
  graphScopeId: "browser-code-" + randomUUID().slice(0, 8),
  graphRevision: "browser-code-r1-" + randomUUID().slice(0, 8),
  entryNodeId: randomUUID(),
  helperNodeId: randomUUID(),
  edgeAssertionId: randomUUID(),
  edgeId: randomUUID(),
  federationPeerId: randomUUID(),
  sourceId: randomUUID(),
  evidenceId: randomUUID(),
  documentId: randomUUID(),
  j1SourceId: randomUUID(),
  j1ArtifactId: randomUUID(),
  authorRulePath: "browser/e2e-rule-" + randomUUID().slice(0, 8) + ".md",
  authorRuleId: "BROWSER-E2E-RULE-" + randomUUID().slice(0, 8).toUpperCase(),
};

const children = [];
const results = [];

function record(name, status, details = {}) {
  results.push({
    name,
    status,
    at: new Date().toISOString(),
    ...details,
  });
}

async function waitForUrl(url, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
      lastError = new Error("HTTP " + response.status);
    } catch (error) {
      lastError = error;
    }
    await delay(500);
  }
  throw new Error(
    "Timed out waiting for " +
      url +
      (lastError ? ": " + String(lastError) : ""),
  );
}

function spawnService(label, command, args, env = {}) {
  const log = createWriteStream(path.join(REPORT_DIR, label + ".log"), {
    flags: "a",
  });
  const child = spawn(command, args, {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  child.on("exit", (code, signal) => {
    log.write(
      "\n[" +
        new Date().toISOString() +
        "] exited code=" +
        code +
        " signal=" +
        signal +
        "\n",
    );
    log.end();
  });
  children.push(child);
  return child;
}

async function stopService(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === "win32" && child.pid) {
    try {
      execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
      });
    } catch {
      child.kill("SIGKILL");
    }
    return;
  }
  const exited = new Promise((resolve) => child.once("exit", resolve));
  try {
    if (process.platform !== "win32" && child.pid) {
      process.kill(-child.pid, "SIGTERM");
    } else {
      child.kill("SIGTERM");
    }
  } catch {
    return;
  }
  await Promise.race([exited, delay(2_000)]);
  if (child.exitCode !== null) return;
  try {
    if (process.platform !== "win32" && child.pid) {
      process.kill(-child.pid, "SIGKILL");
    } else {
      child.kill("SIGKILL");
    }
  } catch {
    return;
  }
  await Promise.race([exited, delay(1_000)]);
}

async function ensureApi() {
  try {
    await waitForUrl(API_URL + "/health/readiness", 1_500);
    return;
  } catch {
    spawnService("api", "pnpm", ["--filter", "@akp/api", "start"], {
      PORT: API_PORT,
    });
    await waitForUrl(API_URL + "/health/readiness");
  }
}

const ADMIN_EMAIL = "admin@localhost";

/** Sets a local password the way an operator does, through stdin. */
function setLocalPassword(email) {
  const password = "browser e2e " + randomUUID();
  execFileSync(
    "pnpm",
    ["akp-operator", "user", "set-password", "--email", email],
    {
      cwd: ROOT,
      input: password + "\n",
      env: { ...process.env, DATABASE_URL },
      shell: process.platform === "win32",
      stdio: ["pipe", "ignore", "inherit"],
    },
  );
  return password;
}

async function signInThroughConsole(page, site, email, password) {
  await page.goto(site + "/login");
  await page.locator('input[name="email"]').fill(email);
  await page.locator('input[name="password"]').fill(password);
  await page.getByRole("button", { name: "Entrar a la consola" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"));
}

async function apiJson(
  pathname,
  { method = "GET", body, token = ADMIN_TOKEN, expected } = {},
) {
  const headers = {
    authorization: "Bearer " + token,
  };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
  }
  if (!["GET", "HEAD"].includes(method)) {
    headers["idempotency-key"] = "browser-" + randomUUID();
  }
  const response = await fetch(API_URL + pathname, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  const payload = text ? JSON.parse(text) : null;
  if (expected !== undefined) {
    assert.equal(
      response.status,
      expected,
      pathname + " returned " + response.status + ": " + text,
    );
  } else {
    assert.ok(
      response.ok,
      pathname + " returned " + response.status + ": " + text,
    );
  }
  return { response, payload };
}

async function setupDatabase(db) {
  const revision = execFileSync(
    "git",
    ["-C", MANAGED_REPO, "rev-parse", "HEAD"],
    { encoding: "utf8" },
  ).trim();
  const canonicalPath = MANAGED_REPO;
  const documentBody =
    "# Browser E2E bootstrap\n\n" +
    "This human-reviewed fixture proves workspace bootstrap retrieval.";
  const documentHash = sha256(documentBody);

  await db.query(
    "insert into vaults(" +
      "id,space_id,canonical_path,name,read_only,current_revision," +
      "vault_key,local_path,visibility,enabled" +
      ") values($1,$2,$3,$4,false,$5,$6,$3,'PRIVATE',true)",
    [
      fixture.vaultId,
      SPACE_ID,
      canonicalPath,
      "Browser E2E Vault",
      revision,
      fixture.vaultKey,
    ],
  );

  await db.query(
    "insert into vault_memberships(" +
      "user_id,vault_id,role,path_prefix,permissions" +
      ") values($1,$2,'ADMIN',null,$3::jsonb)",
    [
      ADMIN_ID,
      fixture.vaultId,
      JSON.stringify([
        "knowledge:read",
        "source:read",
        "source:write",
        "knowledge:propose",
        "knowledge:review",
        "eval:run",
        "admin",
      ]),
    ],
  );

  await db.query(
    "insert into vault_index_revisions(" +
      "space_id,vault_id,corpus_revision,lexical_revision,vector_revision," +
      "graph_revision,context_pack_revision,retrieval_configuration_version," +
      "status,warnings" +
      ") values($1,$2,$3,$3,$3,$3,$3,'browser-e2e','CONSISTENT','[]'::jsonb)",
    [SPACE_ID, fixture.vaultId, revision],
  );

  await db.query(
    "insert into knowledge_documents(" +
      "id,space_id,vault_id,path,external_id,title,type,lifecycle,trust_tier," +
      "current_revision,body_cache,frontmatter,aliases,layer,content_hash," +
      "token_estimate,raw_links" +
      ") values(" +
      "$1,$2,$3,'browser/bootstrap.md','BROWSER-BOOTSTRAP'," +
      "'Browser bootstrap fixture','concept','ACTIVE','HUMAN_REVIEWED'," +
      "$4,$5,$6::jsonb,'{}','concept',$7,24,'[]'::jsonb" +
      ")",
    [
      fixture.documentId,
      SPACE_ID,
      fixture.vaultId,
      revision,
      documentBody,
      JSON.stringify({
        id: "BROWSER-BOOTSTRAP",
        type: "concept",
        title: "Browser bootstrap fixture",
        status: "ACTIVE",
        knowledge_layer: "concept",
      }),
      documentHash,
    ],
  );

  await db.query("insert into users(id,email,display_name) values($1,$2,$3)", [
    fixture.readerId,
    fixture.readerId + "@browser-e2e.test",
    "Browser Read Only",
  ]);
  await db.query(
    "insert into memberships(user_id,space_id,role,path_prefix) " +
      "values($1,$2,'VIEWER',null)",
    [fixture.readerId, SPACE_ID],
  );
  await db.query(
    "insert into vault_memberships(" +
      "user_id,vault_id,role,path_prefix,permissions" +
      ") values($1,$2,'VIEWER',null,$3::jsonb)",
    [
      fixture.readerId,
      fixture.vaultId,
      JSON.stringify(["knowledge:read", "source:read"]),
    ],
  );
  await db.query(
    "insert into api_tokens(user_id,token_hash,label,scopes) " +
      "values($1,$2,'browser-e2e-reader',$3::jsonb)",
    [
      fixture.readerId,
      sha256(fixture.readerToken),
      JSON.stringify({
        spaces: [
          {
            spaceId: SPACE_ID,
            pathPrefix: null,
            permissions: ["knowledge:read", "source:read"],
          },
        ],
      }),
    ],
  );

  const descriptor = {
    schemaVersion: 1,
    sourceSystem: "browser-e2e",
    objectTypes: ["WORK_ITEM"],
    incremental: { cursor: false, webhook: true },
    permissionFidelity: "SOURCE_ACL_MAPPED",
    replication: "FULL_MIRROR",
    dataResidency: "LOCAL",
    attachments: { supported: false },
    rateLimit: { kind: "NONE" },
    checkpointModel: "SOURCE_SEQUENCE",
    deletionPropagation: "TOMBSTONE",
    sourceVersioning: true,
    contentTrust: "UNTRUSTED_EXTERNAL",
  };
  await db.query(
    "insert into source_connector_registrations(" +
      "id,space_id,vault_id,connector_key,source_system,public_key_pem," +
      "descriptor,state,created_by_user_id" +
      ") values($1,$2,$3,'browser-e2e-connector','browser-e2e',$4,$5::jsonb," +
      "'ACTIVE',$6)",
    [
      fixture.connectorId,
      SPACE_ID,
      fixture.vaultId,
      "-----BEGIN PUBLIC KEY-----\n" +
        "BROWSER-E2E-PLACEHOLDER-KEY-MATERIAL\n" +
        "-----END PUBLIC KEY-----",
      JSON.stringify(descriptor),
      ADMIN_ID,
    ],
  );
  await db.query(
    "insert into source_connector_checkpoints(connector_id,applied_sequence) " +
      "values($1,0)",
    [fixture.connectorId],
  );
  await db.query(
    "insert into source_connector_events(" +
      "connector_id,event_id,sequence,occurred_at,operation,object_id," +
      "object_type,source_version,title,content,content_type," +
      "permission_fidelity,permission_uncertain,acl_fingerprint,metadata," +
      "payload_hash,status,error_code,apply_attempts,max_apply_attempts," +
      "next_attempt_at,last_error_at" +
      ") values(" +
      "$1,'browser-failure-1',1,now(),'UPSERT','BROWSER-42','WORK_ITEM','v1'," +
      "'Browser connector failure','retryable payload','text/plain'," +
      "'SOURCE_ACL_MAPPED',false,'browser-acl','{}'::jsonb,$2,'PENDING'," +
      "'PROVIDER_TIMEOUT',3,8,now()+interval '10 minutes',now()" +
      ")",
    [fixture.connectorId, sha256("browser-connector-failure")],
  );

  const browserFederationCapabilities = {
    schemaVersion: 1,
    accessMode: "REMOTE_FEDERATED",
    permissionFidelity: "SOURCE_ACL_EXACT",
    syncFidelity: "APPEND",
    incrementalSync: false,
    deletionPropagation: "NONE",
    cursorOrWebhook: false,
    sourceAuthority: "REFERENCE",
    writeBack: "NONE",
    identityMapping: "EXACT",
    dataResidency: "ORG",
    replayable: false,
    auditTrail: "METADATA_ONLY",
    rateLimit: {
      kind: "DECLARED",
      requestsPerMinute: 120,
      onExceeded: "FAIL_CLOSED",
    },
    degradation: { onUnavailable: "FAIL_CLOSED" },
    health: "UNAVAILABLE",
  };
  await db.query(
    "insert into context_fabric_peers(" +
      "id,organization_id,space_id,peer_key,display_name,endpoint," +
      "discovery_mode,trust_state,capabilities,revision,last_seen_at," +
      "failure_count,circuit_open_until,last_failure_code" +
      ") values(" +
      "$1,'00000000-0000-0000-0000-000000000001',$2,$3," +
      "'Browser degraded federation peer','https://browser-peer.invalid'," +
      "'REMOTE_QUERY','APPROVED',$4::jsonb,'browser-peer-r1',now()," +
      "2,now()+interval '10 minutes','FEDERATION_PEER_TIMEOUT'" +
      ")",
    [
      fixture.federationPeerId,
      SPACE_ID,
      "browser-e2e-peer-" + fixture.federationPeerId.slice(0, 8),
      JSON.stringify(browserFederationCapabilities),
    ],
  );

  await db.query(
    "insert into assurance_runs(" +
      "id,space_id,vault_id,trigger,detectors,status,idempotency_key," +
      "requested_by_user_id,completed_at,result_summary" +
      ") values(" +
      "$1,$2,$3,'MANUAL',array['FRESHNESS'],'COMPLETED'," +
      "'browser-e2e-assurance',$4,now(),'{}'::jsonb" +
      ")",
    [fixture.assuranceRunId, SPACE_ID, fixture.vaultId, ADMIN_ID],
  );
  await db.query(
    "insert into assurance_findings(" +
      "id,run_id,space_id,vault_id,detector,detector_version,severity," +
      "finding_key,subject_kind,subject_id,code,summary,evidence_refs,metadata," +
      "status,category,scope_id,target_ids,support_set_ids,first_seen_at," +
      "last_seen_at,proposed_action,revision_set" +
      ") values(" +
      "$1,$2,$3,$4,'FRESHNESS','1.0.0','HIGH',$5,'DOCUMENT',$6," +
      "'BROWSER_FRESHNESS_STALE','Browser E2E stale finding'," +
      "'[]'::jsonb,'{}'::jsonb,'OPEN','FRESHNESS',$7,$8::jsonb," +
      "'[]'::jsonb,now(),now(),'Acknowledge browser finding',$9::jsonb" +
      ")",
    [
      fixture.assuranceFindingId,
      fixture.assuranceRunId,
      SPACE_ID,
      fixture.vaultId,
      sha256("browser-e2e-finding"),
      fixture.documentId,
      "vault:" + fixture.vaultId,
      JSON.stringify([fixture.documentId]),
      JSON.stringify({ knowledgeGit: revision }),
    ],
  );

  await db.query(
    "insert into federated_graph_projection_revisions(" +
      "id,space_id,vault_id,graph_domain,scope_id,revision,source_revision," +
      "provider,provider_version,configuration_version,lifecycle,freshness," +
      "built_at,activated_at,last_successful_update" +
      ") values(" +
      "$1,$2,$3,'CODE',$4,$5,$6," +
      "'browser-e2e','1','browser-e2e-v1','ACTIVE','FRESH'," +
      "now(),now(),now()" +
      ")",
    [
      fixture.projectionId,
      SPACE_ID,
      fixture.vaultId,
      fixture.graphScopeId,
      fixture.graphRevision,
      revision,
    ],
  );

  const entryPayload = {
    title: "BrowserEntry",
    qualifiedName: "BrowserEntry",
    path: "src/browser-entry.ts",
    lineStart: 1,
    lineEnd: 12,
  };
  const helperPayload = {
    title: "BrowserHelper",
    qualifiedName: "BrowserHelper",
    path: "src/browser-helper.ts",
    lineStart: 1,
    lineEnd: 8,
  };

  for (const [id, key, payload] of [
    [fixture.entryNodeId, "BrowserEntry", entryPayload],
    [fixture.helperNodeId, "BrowserHelper", helperPayload],
  ]) {
    await db.query(
      "insert into federated_graph_nodes(" +
        "id,space_id,vault_id,graph_domain,scope_id,kind,canonical_key," +
        "revision,authorization_path,payload,payload_hash" +
        ") values($1,$2,$3,'CODE',$4,'FUNCTION',$5," +
        "$6,null,$7::jsonb,$8)",
      [
        id,
        SPACE_ID,
        fixture.vaultId,
        fixture.graphScopeId,
        key,
        fixture.graphRevision,
        JSON.stringify(payload),
        sha256(JSON.stringify(payload)),
      ],
    );
    await db.query(
      "insert into federated_graph_projection_nodes(" +
        "projection_revision_id,node_id" +
        ") values($1,$2)",
      [fixture.projectionId, id],
    );
  }

  const browserEdgeHash = sha256("browser-code-edge");
  await db.query(
    "insert into federated_graph_relationship_assertions(" +
      "id,space_id,owner_graph_domain,from_node_id,to_node_id,relation_type," +
      "authorization_path,lifecycle,derivation,source_ids,evidence_ids," +
      "locator_refs,provenance_revision,support_set_id,confidence,valid_from," +
      "valid_to,recorded_at,assertion_hash" +
      ") values(" +
      "$1,$2,'CODE',$3,$4,'CALLS',null,'ACTIVE','STATICALLY_RESOLVED'," +
      "'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,$6,null,1.0," +
      "'2026-06-01T00:00:00.000Z',null,'2026-06-01T00:00:00.000Z',$5" +
      ")",
    [
      fixture.edgeAssertionId,
      SPACE_ID,
      fixture.entryNodeId,
      fixture.helperNodeId,
      browserEdgeHash,
      fixture.graphRevision,
    ],
  );

  await db.query(
    "insert into federated_graph_edges(" +
      "id,space_id,owner_graph_domain,from_node_id,to_node_id,relation_type," +
      "authorization_path,derivation,source_ids,evidence_ids,locator_refs," +
      "provenance_revision,support_set_id,confidence,valid_from,valid_to," +
      "recorded_at,provenance_hash,assertion_id" +
      ") values(" +
      "$1,$2,'CODE',$3,$4,'CALLS',null,'STATICALLY_RESOLVED'," +
      "'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,$7,null,1.0," +
      "'2026-06-01T00:00:00.000Z',null,'2026-06-01T00:00:00.000Z',$5,$6" +
      ")",
    [
      fixture.edgeId,
      SPACE_ID,
      fixture.entryNodeId,
      fixture.helperNodeId,
      browserEdgeHash,
      fixture.edgeAssertionId,
      fixture.graphRevision,
    ],
  );
  await db.query(
    "insert into federated_graph_projection_edges(" +
      "projection_revision_id,edge_id" +
      ") values($1,$2)",
    [fixture.projectionId, fixture.edgeId],
  );

  return revision;
}

async function seedReviewEvidence(db, reviewId) {
  const excerpt =
    "Browser evidence proves the review workspace renders grounded context.";
  await db.query(
    "insert into sources(" +
      "id,space_id,vault_id,title,source_uri,media_type,sha256,byte_size," +
      "object_key,status,metadata,created_by" +
      ") values($1,$2,$3,'Browser evidence',$4,'text/plain',$5,$6,$7," +
      "'ACTIVE','{}'::jsonb,$8)",
    [
      fixture.sourceId,
      SPACE_ID,
      fixture.vaultId,
      "browser://evidence/" + fixture.sourceId,
      sha256(excerpt),
      Buffer.byteLength(excerpt),
      "browser-e2e/" + fixture.sourceId + ".txt",
      ADMIN_ID,
    ],
  );
  await db.query(
    "insert into evidence(" +
      "id,space_id,vault_id,source_id,locator,content_hash,excerpt,review_status" +
      ") values($1,$2,$3,$4,$5::jsonb,$6,$7,'REVIEWED')",
    [
      fixture.evidenceId,
      SPACE_ID,
      fixture.vaultId,
      fixture.sourceId,
      JSON.stringify({ kind: "browser-e2e", line: 1 }),
      sha256(excerpt),
      excerpt,
    ],
  );
  await db.query(
    "update reviews set impact_manifest=jsonb_set(" +
      "impact_manifest,'{evidenceIds}',to_jsonb($2::text[]),true" +
      ") where id=$1",
    [reviewId, [fixture.evidenceId]],
  );
  return excerpt;
}

/**
 * J1 fixture: an extracted PDF source with its Markdown projection (page
 * markers included) and a classification proposal whose evidence passage
 * sits on page 2. The E2E runs no extraction worker and no object store, so
 * the rows the worker would write are seeded directly.
 */
async function seedJ1Source(db) {
  const title = "Browser J1 contract";
  const quote =
    "Teams must record every architecture decision with its rationale.";
  const markdown =
    "<!-- akp-locator: page=1; line=1 -->\n" +
    "# Browser J1 contract\n\n" +
    "Page one introduces the browser fixture.\n\n" +
    "<!-- akp-locator: page=2; line=1 -->\n" +
    quote +
    "\n";
  const start = markdown.indexOf(quote);
  const sourceHash = sha256("browser-j1-source-" + fixture.j1SourceId);
  const extractor = "browser-e2e";
  const extractorVersion = "1.0";
  const documentArtifact = {
    source_id: fixture.j1SourceId,
    source_hash: sourceHash,
    media_type: "application/pdf",
    extractor,
    extractor_version: extractorVersion,
    configuration: {},
    headings: [
      { id: "h1", kind: "heading", text: title, locator: { page: 1 } },
    ],
    paragraphs: [
      {
        id: "p1",
        kind: "paragraph",
        text: "Page one introduces the browser fixture.",
        locator: { page: 1 },
      },
      { id: "p2", kind: "paragraph", text: quote, locator: { page: 2 } },
    ],
  };
  await db.query(
    "insert into sources(" +
      "id,space_id,vault_id,title,source_uri,media_type,sha256,byte_size," +
      "object_key,status,metadata,created_by" +
      ") values($1,$2,$3,$4,$5,'application/pdf',$6,$7,$8," +
      "'ACTIVE','{}'::jsonb,$9)",
    [
      fixture.j1SourceId,
      SPACE_ID,
      fixture.vaultId,
      title,
      "browser://j1/" + fixture.j1SourceId,
      sourceHash,
      2048,
      "browser-e2e/" + fixture.j1SourceId + ".pdf",
      ADMIN_ID,
    ],
  );
  await db.query(
    "insert into source_artifacts(" +
      "id,source_id,kind,object_key,source_hash,extractor,extractor_version," +
      "quality,metadata,document_artifact,artifact_schema_version," +
      "configuration_hash,structured_content_hash,source_markdown," +
      "source_markdown_hash,source_markdown_renderer_version" +
      ") values($1,$2,'document-artifact',$3,$4,$5,$6,'HIGH','{}'::jsonb," +
      "$7::jsonb,'1.0',$8,$9,$10,$11,'1.0')",
    [
      fixture.j1ArtifactId,
      fixture.j1SourceId,
      "browser-e2e/" + fixture.j1SourceId + ".artifact.json",
      sourceHash,
      extractor,
      extractorVersion,
      JSON.stringify(documentArtifact),
      sha256("{}"),
      sha256(JSON.stringify(documentArtifact)),
      markdown,
      sha256(markdown),
    ],
  );
  await db.query(
    "insert into source_classifications(" +
      "source_id,source_hash,classifier_key,profile_hash,space_id," +
      "provider_kind,model,prompt_version,outcome,labels,selected,language" +
      ") values($1,$2,$3,'browser-e2e-profile',$4,'OLLAMA_LOCAL'," +
      "'browser-e2e-classifier','browser-e2e-1','CLASSIFIED',$5::jsonb," +
      "array['decision'],'en')",
    [
      fixture.j1SourceId,
      sourceHash,
      sha256("browser-e2e-classifier"),
      SPACE_ID,
      JSON.stringify([
        {
          kind: "decision",
          score: 0.87,
          evidence: { quote, start, end: start + quote.length },
        },
      ]),
    ],
  );
  return { title, quote };
}

/**
 * A two-page PDF with a Helvetica text layer. The marker makes its bytes,
 * and so its content hash, new on every run.
 */
function textLayerPdf(marker) {
  const escape = (text) => text.replace(/[\\()]/g, (char) => "\\" + char);
  const pages = [
    "BT /F1 18 Tf 72 700 Td (" + escape("Browser upload " + marker) + ") Tj ET",
    "BT /F1 12 Tf 72 640 Td (" +
      escape("Parked deliveries add random jitter " + marker) +
      ") Tj 0 -16 Td (before each retry.) Tj ET",
  ];
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>",
  ];
  pages.forEach((stream, index) => {
    objects.push(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] " +
        "/Resources << /Font << /F1 7 0 R >> >> /Contents " +
        (4 + index * 2) +
        " 0 R >>",
    );
    objects.push(
      "<< /Length " +
        Buffer.byteLength(stream, "latin1") +
        " >>\nstream\n" +
        stream +
        "\nendstream",
    );
  });
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  let body = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body, "latin1"));
    body += index + 1 + " 0 obj\n" + object + "\nendobj\n";
  });
  const xref = Buffer.byteLength(body, "latin1");
  body += "xref\n0 " + (objects.length + 1) + "\n0000000000 65535 f \n";
  for (const offset of offsets)
    body += String(offset).padStart(10, "0") + " 00000 n \n";
  body +=
    "trailer\n<< /Size " +
    (objects.length + 1) +
    " /Root 1 0 R >>\nstartxref\n" +
    xref +
    "\n%%EOF\n";
  return Buffer.from(body, "latin1");
}

/**
 * A one-page PDF whose only content is a JPEG scan: no text layer, so the
 * extractor has to read it with OCR. The comment makes the bytes new on
 * every run even when the rendered words repeat.
 */
function scannedPdf(jpeg, width, height, marker) {
  const parts = [];
  const offsets = [];
  let length = 0;
  const push = (chunk) => {
    const buffer =
      typeof chunk === "string" ? Buffer.from(chunk, "latin1") : chunk;
    parts.push(buffer);
    length += buffer.length;
  };
  const content = "q 612 0 0 792 0 0 cm /Scan Do Q";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] " +
      "/Resources << /XObject << /Scan 5 0 R >> >> /Contents 4 0 R >>",
    "<< /Length " + content.length + " >>\nstream\n" + content + "\nendstream",
    null,
  ];
  push("%PDF-1.4\n% scan " + marker + "\n");
  objects.forEach((object, index) => {
    offsets.push(length);
    push(index + 1 + " 0 obj\n");
    if (object === null) {
      push(
        "<< /Type /XObject /Subtype /Image /Width " +
          width +
          " /Height " +
          height +
          " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode " +
          "/Length " +
          jpeg.length +
          " >>\nstream\n",
      );
      push(jpeg);
      push("\nendstream");
    } else {
      push(object);
    }
    push("\nendobj\n");
  });
  const xref = length;
  let trailer = "xref\n0 " + (objects.length + 1) + "\n0000000000 65535 f \n";
  for (const offset of offsets)
    trailer += String(offset).padStart(10, "0") + " 00000 n \n";
  trailer +=
    "trailer\n<< /Size " +
    (objects.length + 1) +
    " /Root 1 0 R >>\nstartxref\n" +
    xref +
    "\n%%EOF\n";
  push(trailer);
  return Buffer.concat(parts);
}

/** Plain words OCR reads reliably; a few of them make a page's text unique. */
const SCAN_WORDS = [
  "harbor",
  "lantern",
  "meadow",
  "copper",
  "orchard",
  "granite",
  "timber",
  "canyon",
  "harvest",
  "maple",
  "summit",
  "willow",
];

/**
 * The local model for the document classifier role. With
 * AKP_BROWSER_E2E_CLASSIFIER_MODEL set, a model installed on the private
 * Ollama at 127.0.0.1:11439 classifies the document. Without it, a stand-in
 * Ollama endpoint on the same address answers with the profile's decision
 * kind and a sentence copied from the document, so the worker's pass,
 * evidence location, storage and the source page still run for real.
 */
async function classifierModel() {
  const baseUrl = "http://127.0.0.1:11439";
  const requested = process.env.AKP_BROWSER_E2E_CLASSIFIER_MODEL;
  if (requested) {
    const tags = await (
      await fetch(baseUrl + "/api/tags", { signal: AbortSignal.timeout(5000) })
    ).json();
    const installed = tags.models?.find(
      (entry) => entry.name === requested || entry.model === requested,
    );
    assert.ok(
      installed?.digest,
      "classifier model not installed: " + requested,
    );
    return {
      model: requested,
      modelDigest: installed.digest,
      baseUrl,
      standIn: false,
      close: async () => undefined,
    };
  }
  const model = "browser-e2e-classifier:latest";
  const modelDigest = sha256(model);
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    response.setHeader("content-type", "application/json");
    if (request.url === "/api/tags") {
      response.end(
        JSON.stringify({
          models: [{ name: model, model, digest: modelDigest }],
        }),
      );
      return;
    }
    const body = JSON.parse(raw || "{}");
    const system =
      body.messages?.find((m) => m.role === "system")?.content ?? "";
    const user = body.messages?.find((m) => m.role === "user")?.content ?? "";
    const document = user.split("<<<\n")[1]?.split("\n>>>")[0] ?? "";
    const sentence = document
      .split("\n")
      .map((line) => line.trim())
      .find((line) => /^We will /u.test(line));
    const labels =
      /^- decision: /mu.test(system) && sentence
        ? [{ kind: "decision", confidence: 0.91, evidence: sentence }]
        : [];
    response.end(
      JSON.stringify({
        message: { content: JSON.stringify({ labels, language: "en" }) },
      }),
    );
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(11439, "127.0.0.1", resolve);
  });
  return {
    model,
    modelDigest,
    baseUrl,
    standIn: true,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/**
 * One bounded worker drain; returns its JSON report line and raw output. The
 * child runs asynchronously so a model stand-in served from this process can
 * answer the worker while it drains.
 */
async function drainWorker(deadlineMs, env = {}, timeout = 180_000) {
  const drain = await new Promise((resolve) => {
    const child = spawn("pnpm", ["--filter", "@akp/worker", "start"], {
      cwd: ROOT,
      env: {
        ...process.env,
        ...RAW_STORE_ENV,
        AKP_WORKER_DRAIN: "true",
        AKP_WORKER_DRAIN_DEADLINE_MS: String(deadlineMs),
        AKP_MANAGED_REPO: MANAGED_REPO,
        ...env,
      },
      shell: process.platform === "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
    const timer = setTimeout(() => child.kill(), timeout);
    child.on("close", () => {
      clearTimeout(timer);
      resolve({ stdout, stderr });
    });
  });
  const output = (drain.stdout ?? "") + "\n" + (drain.stderr ?? "");
  // The drain report is one JSON line, on stderr when the drain fails.
  const report = output
    .split("\n")
    .reverse()
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .find((entry) => entry?.mode === "DRAIN");
  return { report, output };
}

/** The page's whole text, technical detail included: opens every disclosure. */
async function fullText(page) {
  await page.evaluate(() => {
    for (const detail of document.querySelectorAll("#main-content details"))
      detail.open = true;
    // Side sheets keep technical data out of the page until they are opened.
    for (const sheet of document.querySelectorAll("dialog.drawer"))
      sheet.setAttribute("open", "");
  });
  const text = await page.locator("body").innerText();
  await page.evaluate(() => {
    for (const sheet of document.querySelectorAll("dialog.drawer"))
      sheet.removeAttribute("open");
  });
  return text;
}

async function screenshot(page, name) {
  try {
    await page.screenshot({
      path: path.join(
        REPORT_DIR,
        name.replace(/[^a-z0-9_-]+/gi, "-").toLowerCase() + ".png",
      ),
      fullPage: true,
    });
  } catch {
    // Best-effort diagnostics only.
  }
}

async function browserStep(t, name, pages, fn, { timeout = 45_000 } = {}) {
  await t.test(name, { timeout }, async () => {
    const started = Date.now();
    console.log(`[browser-e2e] START ${name}`);
    try {
      const details = await fn();
      record(name, "PASSED", {
        durationMs: Date.now() - started,
        ...(details ?? {}),
      });
      // Every passing step leaves a screenshot of what the operator saw.
      await screenshot(pages.admin, name + "-admin");
      console.log(`[browser-e2e] PASS ${name}`);
    } catch (error) {
      for (const [label, page] of Object.entries(pages)) {
        await screenshot(page, name + "-" + label);
      }
      record(name, "FAILED", {
        durationMs: Date.now() - started,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  });
}

test("critical browser workflows", { timeout: 1_800_000 }, async (t) => {
  await mkdir(REPORT_DIR, { recursive: true });
  const db = new Client({ connectionString: DATABASE_URL });
  let browser;
  let adminPage;
  let readerPage;
  let apiWasSpawned = false;
  let databaseConnected = false;

  try {
    await db.connect();
    databaseConnected = true;
    const corpusRevision = await setupDatabase(db);

    try {
      await waitForUrl(API_URL + "/health/readiness", 1_500);
    } catch {
      apiWasSpawned = true;
      spawnService("api", "pnpm", ["--filter", "@akp/api", "start"], {
        PORT: API_PORT,
        ...RAW_STORE_ENV,
      });
      await waitForUrl(API_URL + "/health/readiness");
    }

    const session = (
      await apiJson("/v1/sessions", {
        method: "POST",
        body: {
          purpose: "Browser E2E workspace bootstrap",
          contextBudget: 4096,
          spaceId: SPACE_ID,
          vaultId: fixture.vaultId,
        },
      })
    ).payload;

    await apiJson("/v1/sessions/" + session.id + "/participants", {
      method: "POST",
      body: { userId: fixture.readerId },
    });

    const bootstrap = (
      await apiJson("/v1/sessions/" + session.id + "/bootstrap", {
        method: "POST",
        body: {
          query: "Browser E2E bootstrap",
          intent: "WORKFLOW_EXECUTION",
          packetMode: "COMPACT_AGENT_PACKET",
        },
      })
    ).payload;

    const claim = (
      await apiJson("/v1/sessions/" + session.id + "/claims", {
        method: "POST",
        body: {
          workKey: "browser/task-1",
          leaseSeconds: 300,
        },
      })
    ).payload;

    await apiJson("/v1/sessions/" + session.id + "/claims/handoff", {
      method: "POST",
      body: {
        workKey: "browser/task-1",
        toUserId: fixture.readerId,
        fencingToken: claim.fencingToken,
        leaseSeconds: 300,
        summary: "Browser handoff verified",
        completed: ["Bootstrap context pinned"],
        remaining: ["Review evidence"],
        blockers: [],
        changedResourceRefs: ["browser/task-1"],
        evidenceRefs: [
          bootstrap.context?.packetId ?? bootstrap.packetId ?? "packet",
        ],
        questions: ["Can the reader continue safely?"],
      },
    });

    spawnService(
      "web-admin",
      "pnpm",
      [
        "--filter",
        "@akp/web",
        "exec",
        "next",
        "start",
        "-H",
        "127.0.0.1",
        "-p",
        "3100",
      ],
      { AKP_API_URL: API_URL },
    );
    spawnService(
      "web-reader",
      "pnpm",
      [
        "--filter",
        "@akp/web",
        "exec",
        "next",
        "start",
        "-H",
        "127.0.0.1",
        "-p",
        "3101",
      ],
      { AKP_API_URL: API_URL },
    );
    await Promise.all([waitForUrl(ADMIN_WEB), waitForUrl(READER_WEB)]);

    browser = await chromium.launch({ headless: true });
    const adminContext = await browser.newContext({ locale: "es-ES" });
    const readerContext = await browser.newContext({ locale: "es-ES" });
    adminPage = await adminContext.newPage();
    readerPage = await readerContext.newPage();
    // The console has no credential of its own and an API token cannot open
    // a Web session: each person signs in with the local password the
    // operator set for them.
    await signInThroughConsole(
      adminPage,
      ADMIN_WEB,
      ADMIN_EMAIL,
      setLocalPassword(ADMIN_EMAIL),
    );
    await signInThroughConsole(
      readerPage,
      READER_WEB,
      fixture.readerId + "@browser-e2e.test",
      setLocalPassword(fixture.readerId + "@browser-e2e.test"),
    );
    const pages = { admin: adminPage, reader: readerPage };

    await browserStep(t, "1 bootstrap workspace", pages, async () => {
      await adminPage.goto(ADMIN_WEB + "/sessions/" + session.id);
      await adminPage
        .getByRole("heading", {
          name: "Browser E2E workspace bootstrap",
          exact: true,
        })
        .waitFor();
      const body = await fullText(adminPage);
      assert.match(body, /Browser E2E workspace bootstrap/);
      assert.match(body, /Contexto usado por el agente/);
      assert.match(body, /paquetes? de contexto/);
      assert.match(body, /Al día/);
      assert.match(body, /Copia para trabajar sin conexión/);
      assert.match(body, /Antigüedad/);
      assert.match(body, /FEDERATION_REMOTE_QUERY/);
      assert.match(body, /CONNECTOR_LIVE_READ/);
      assert.match(body, /Ningún borrador espera para enviarse/);
    });

    await browserStep(t, "1b federation partial state", pages, async () => {
      await adminPage.goto(ADMIN_WEB + "/");
      await adminPage.getByText("Federación", { exact: true }).waitFor();
      const body = await fullText(adminPage);
      assert.match(body, /Federación/i);
      assert.match(body, /Parcial/i);
      assert.match(body, /FEDERATION_PEER_TIMEOUT/);
      assert.match(body, /conexiones en pausa 1/);
    });

    await browserStep(t, "7 agent claim and handoff", pages, async () => {
      await adminPage.goto(ADMIN_WEB + "/sessions/" + session.id);
      await adminPage
        .getByText("Browser handoff verified", { exact: true })
        .waitFor();
      const body = await adminPage.locator("body").innerText();
      assert.match(body, /browser\/task-1/);
      assert.match(body, /Browser handoff verified/);
      assert.match(body, /[Tt]raspaso/);
    });

    await browserStep(
      t,
      "2a author autosave survives Git failure",
      pages,
      async () => {
        const canonicalHeadBefore = execFileSync(
          "git",
          ["-C", MANAGED_REPO, "rev-parse", "HEAD"],
          { encoding: "utf8" },
        ).trim();
        const disabledRepository = MANAGED_REPO + ".browser-e2e-disabled";
        const recoverySummary = "Browser E2E autosave recovery";
        const recoveryContent = [
          "---",
          "id: BROWSER-E2E-RECOVERY",
          "type: rule",
          "title: Browser E2E recovery",
          "status: ACTIVE",
          "knowledge_layer: rules",
          "---",
          "",
          "# Browser E2E recovery",
          "",
          "Local recovery must survive a failed governed Git save.",
        ].join("\n");

        await adminPage.goto(ADMIN_WEB + "/author");
        await adminPage
          .getByRole("button", { name: "Markdown", exact: true })
          .click();
        await adminPage
          .locator('select[name="vaultId"]')
          .selectOption(fixture.vaultId);
        await adminPage
          .locator('textarea[name="summary"]')
          .fill(recoverySummary);
        await adminPage
          .locator('input[name="path"]')
          .fill("browser/e2e-recovery.md");
        await adminPage
          .locator('textarea[name="reason"]')
          .fill("Prove autosave recovery after Git failure");
        await adminPage
          .locator('textarea[name="content"]')
          .fill(recoveryContent);

        await adminPage.waitForFunction(
          ({ expectedSummary, expectedContent }) => {
            const raw = window.localStorage.getItem("akp.author.recovery.v1");
            if (!raw) return false;
            try {
              const parsed = JSON.parse(raw);
              return (
                parsed.summary === expectedSummary &&
                parsed.content === expectedContent
              );
            } catch {
              return false;
            }
          },
          {
            expectedSummary: recoverySummary,
            expectedContent: recoveryContent,
          },
        );

        await rm(disabledRepository, { recursive: true, force: true });
        await rename(MANAGED_REPO, disabledRepository);
        try {
          await writeFile(
            MANAGED_REPO,
            "browser-e2e managed repository unavailable\n",
            "utf8",
          );
          await adminPage
            .getByRole("button", { name: "Guardar borrador" })
            .click();
          await adminPage
            .getByRole("alert")
            .getByText(/No se pudo guardar:/)
            .waitFor();
        } finally {
          await rm(MANAGED_REPO, { recursive: true, force: true });
          await rename(disabledRepository, MANAGED_REPO);
        }

        assert.equal(
          execFileSync("git", ["-C", MANAGED_REPO, "rev-parse", "HEAD"], {
            encoding: "utf8",
          }).trim(),
          canonicalHeadBefore,
        );

        await adminPage.reload();
        await adminPage.waitForFunction(
          (summary) =>
            document.querySelector('textarea[name="summary"]')?.value ===
            summary,
          recoverySummary,
        );
        assert.equal(
          await adminPage.locator('textarea[name="summary"]').inputValue(),
          recoverySummary,
        );
        assert.equal(
          await adminPage.locator('textarea[name="content"]').inputValue(),
          recoveryContent,
        );
        assert.equal(
          execFileSync("git", ["-C", MANAGED_REPO, "rev-parse", "HEAD"], {
            encoding: "utf8",
          }).trim(),
          canonicalHeadBefore,
        );

        await adminPage
          .getByRole("button", { name: "Descartar lo que he escrito" })
          .click();
        await adminPage.getByRole("button", { name: "Sí, descartar" }).click();
      },
    );

    let reviewId = "";
    await browserStep(t, "2 author save and submit", pages, async () => {
      await adminPage.goto(ADMIN_WEB + "/author");
      await adminPage
        .getByRole("button", { name: "Markdown", exact: true })
        .click();
      await adminPage
        .locator('select[name="vaultId"]')
        .selectOption(fixture.vaultId);
      await adminPage
        .locator('textarea[name="summary"]')
        .fill("Browser E2E governed authoring");
      await adminPage
        .locator('input[name="path"]')
        .fill(fixture.authorRulePath);
      await adminPage
        .locator('textarea[name="reason"]')
        .fill("Browser E2E governed authoring flow");
      await adminPage
        .locator('textarea[name="content"]')
        .fill(
          [
            "---",
            `id: ${fixture.authorRuleId}`,
            "type: rule",
            "title: Browser E2E rule",
            "status: ACTIVE",
            "knowledge_layer: rules",
            "---",
            "",
            "# Browser E2E rule",
            "",
            "A governed browser proposal must require human review.",
          ].join("\n"),
        );
      await adminPage.getByRole("button", { name: "Guardar borrador" }).click();
      await adminPage
        .getByRole("heading", { name: "Borrador guardado", exact: true })
        .waitFor();
      const codes = await adminPage.locator("code").allTextContents();
      reviewId =
        codes
          .find((value) =>
            /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
              value.trim(),
            ),
          )
          ?.trim() ?? "";
      assert.match(reviewId, /^[0-9a-f-]{36}$/i);

      await seedReviewEvidence(db, reviewId);
      await adminPage
        .getByRole("button", { name: "Enviar a revisión" })
        .click();
      await adminPage
        .getByText(/Enviado a revisión\./)
        .first()
        .waitFor();
    });

    await browserStep(t, "3 review approve with evidence", pages, async () => {
      await adminPage.goto(ADMIN_WEB + "/reviews/" + reviewId);
      await adminPage
        .getByText(
          "Browser evidence proves the review workspace renders grounded context.",
          { exact: true },
        )
        .waitFor();
      const body = await adminPage.locator("body").innerText();
      assert.match(
        body,
        /Browser evidence proves the review workspace renders grounded context/,
      );
      await adminPage
        .locator('input[name="reason"]')
        .first()
        .fill("Browser E2E evidence verified");
      await adminPage
        .getByRole("button", { name: "Aprobar y publicar" })
        .click();
      await adminPage.getByText("Aprobada", { exact: true }).first().waitFor();
    });

    let deniedReviewId = "";
    await browserStep(t, "4 denied unauthorized approve", pages, async () => {
      const proposal = (
        await apiJson("/v1/proposals", {
          method: "POST",
          body: {
            spaceId: SPACE_ID,
            vaultId: fixture.vaultId,
            summary: "Browser reader denial",
            changes: [
              {
                path: "browser/reader-denial.md",
                reason: "Exercise read-only review denial",
                content: [
                  "---",
                  "id: BROWSER-READER-DENIAL",
                  "type: rule",
                  "title: Browser reader denial",
                  "status: ACTIVE",
                  "knowledge_layer: rules",
                  "---",
                  "",
                  "# Browser reader denial",
                  "",
                  "A read-only browser identity must never approve.",
                ].join("\n"),
              },
            ],
          },
        })
      ).payload;
      deniedReviewId = proposal.reviewId;
      await readerPage.goto(READER_WEB + "/reviews/" + deniedReviewId);
      await readerPage
        .getByText("Esta sesión puede leer la revisión, pero no decidirla.", {
          exact: true,
        })
        .waitFor();
      const body = await readerPage.locator("body").innerText();
      assert.match(body, /leer la revisión, pero no decidirla|no decidir/i);
      assert.equal(
        await readerPage
          .getByRole("button", { name: "Aprobar y publicar" })
          .count(),
        0,
      );

      const request = await playwrightRequest.newContext({
        baseURL: API_URL,
        extraHTTPHeaders: {
          authorization: "Bearer " + fixture.readerToken,
          "content-type": "application/json",
          "idempotency-key": "browser-reader-denied-" + randomUUID(),
        },
      });
      try {
        const response = await request.post(
          "/v1/reviews/" + deniedReviewId + "/decision",
          {
            data: {
              decision: "APPROVE",
              reason: "This must be denied",
            },
          },
        );
        assert.equal(response.status(), 403);
      } finally {
        await request.dispose();
      }
    });

    await browserStep(t, "5a stale graph state", pages, async () => {
      await db.query(
        "update federated_graph_projection_revisions " +
          "set freshness='STALE',updated_at=now() where id=$1",
        [fixture.projectionId],
      );
      try {
        await adminPage.goto(
          ADMIN_WEB + "/graph?vaultId=" + encodeURIComponent(fixture.vaultId),
        );
        await adminPage
          .getByText(
            /Un elemento puede estar anticuado|\d+ elementos pueden estar anticuados/u,
          )
          .waitFor();
      } finally {
        await db.query(
          "update federated_graph_projection_revisions " +
            "set freshness='FRESH',updated_at=now() where id=$1",
          [fixture.projectionId],
        );
      }
    });

    await browserStep(t, "5 code impact visualization", pages, async () => {
      await adminPage.goto(
        ADMIN_WEB + "/graph?vaultId=" + encodeURIComponent(fixture.vaultId),
      );
      const entryRow = adminPage.locator("tr", { hasText: "BrowserEntry" });
      await entryRow
        .getByRole("button", { name: /Seleccionar|Seleccionado/ })
        .click();
      await adminPage
        .getByLabel("Documento de destino")
        .selectOption("federated:" + fixture.helperNodeId);
      await adminPage
        .getByText("Hay un camino que pasa por 2 elementos.", { exact: true })
        .waitFor();
      const body = await fullText(adminPage);
      assert.match(body, /Obtenida al analizar el código/);
      assert.match(body, /Estado de la afirmación\s+ACTIVE/);
      assert.match(body, /Estado en el tiempo\s+CURRENT/);
      assert.match(body, /Válida desde\s+2026-06-01T00:00:00\.000Z/);
      assert.doesNotMatch(body, /Válida hasta\s+\d/);
      assert.match(body, /Registrada\s+2026-06-01T00:00:00\.000Z/);
    });

    await browserStep(t, "6 temporal as-of view", pages, async () => {
      const asOf = "2026-01-01T00:00:00.000Z";
      await adminPage.goto(
        ADMIN_WEB +
          "/graph?vaultId=" +
          encodeURIComponent(fixture.vaultId) +
          "&asOf=" +
          encodeURIComponent(asOf),
      );
      const entryRow = adminPage.locator("tr", { hasText: "BrowserEntry" });
      await entryRow
        .getByRole("button", { name: /Seleccionar|Seleccionado/ })
        .click();
      // The relation began in June: in January there was no path to draw.
      await adminPage
        .getByText("En esa fecha no tenía relaciones registradas.", {
          exact: true,
        })
        .waitFor();
      assert.equal(
        await adminPage.getByLabel("Documento de destino").count(),
        0,
      );
      const body = await fullText(adminPage);
      assert.match(
        body,
        /Las relaciones entre código y sistemas son las que valían el 1 ene 2026/,
      );
      assert.match(body, /2026-01-01T00:00:00.000Z/);
    });

    await browserStep(
      t,
      "6b historical superseded assertion",
      pages,
      async () => {
        await db.query(
          "update federated_graph_relationship_assertions " +
            "set lifecycle='SUPERSEDED',valid_to='2026-07-01T00:00:00.000Z'," +
            "updated_at=now() where id=$1",
          [fixture.edgeAssertionId],
        );
        try {
          const asOf = "2026-06-15T00:00:00.000Z";
          await adminPage.goto(
            ADMIN_WEB +
              "/graph?vaultId=" +
              encodeURIComponent(fixture.vaultId) +
              "&asOf=" +
              encodeURIComponent(asOf),
          );
          const entryRow = adminPage.locator("tr", {
            hasText: "BrowserEntry",
          });
          await entryRow
            .getByRole("button", { name: /Seleccionar|Seleccionado/ })
            .click();
          await adminPage
            .getByLabel("Documento de destino")
            .selectOption("federated:" + fixture.helperNodeId);
          await adminPage
            .getByText("Hay un camino que pasa por 2 elementos.", {
              exact: true,
            })
            .waitFor();
          const body = await fullText(adminPage);
          assert.match(body, /son las que valían el 15 jun 2026/);
          assert.match(body, /Estado de la afirmación\s+SUPERSEDED/);
          assert.match(body, /Estado en el tiempo\s+SUPERSEDED/);
          assert.match(body, /Válida desde\s+2026-06-01T00:00:00\.000Z/);
          assert.match(body, /Válida hasta\s+2026-07-01T00:00:00\.000Z/);
          assert.match(body, /Registrada\s+2026-06-01T00:00:00\.000Z/);
        } finally {
          await db.query(
            "update federated_graph_relationship_assertions " +
              "set lifecycle='ACTIVE',valid_to=null,updated_at=now() where id=$1",
            [fixture.edgeAssertionId],
          );
        }
      },
    );

    await browserStep(
      t,
      "6c reasoning planner fallback state",
      pages,
      async () => {
        await db.query("delete from vault_index_revisions where vault_id=$1", [
          fixture.vaultId,
        ]);
        try {
          await adminPage.goto(
            ADMIN_WEB +
              "/search?vaultId=" +
              encodeURIComponent(fixture.vaultId) +
              "&q=" +
              encodeURIComponent("BROWSER-BOOTSTRAP") +
              "&reasoningMode=PLAN",
          );
          await adminPage
            .getByRole("button", { name: "Diagnóstico de la búsqueda" })
            .waitFor();
          const body = await fullText(adminPage);
          assert.match(body, /Solicitado PLAN · ejecución DIRECT_FALLBACK/);
          assert.match(
            body,
            /La búsqueda por pasos no estaba disponible o falló/,
          );
        } finally {
          await db.query(
            "insert into vault_index_revisions(" +
              "space_id,vault_id,corpus_revision,lexical_revision," +
              "vector_revision,graph_revision,context_pack_revision," +
              "retrieval_configuration_version,status,warnings" +
              ") values($1,$2,$3,$3,$3,$3,$3,'browser-e2e'," +
              "'CONSISTENT','[]'::jsonb)",
            [SPACE_ID, fixture.vaultId, corpusRevision],
          );
        }
      },
    );

    await browserStep(t, "8 connector failure state", pages, async () => {
      await adminPage.goto(
        ADMIN_WEB +
          "/admin/connectors?vaultId=" +
          encodeURIComponent(fixture.vaultId),
      );
      await adminPage
        .getByText("browser-e2e-connector", { exact: true })
        .first()
        .waitFor();
      const body = await fullText(adminPage);
      assert.match(body, /browser-e2e-connector/);
      assert.match(body, /PROVIDER_TIMEOUT/);
      assert.match(body, /pendientes 1/);
      assert.match(body, /reintentos 1/);
    });

    await browserStep(t, "9 assurance finding triage", pages, async () => {
      await adminPage.goto(
        ADMIN_WEB +
          "/admin/assurance?vaultId=" +
          encodeURIComponent(fixture.vaultId),
      );
      await adminPage
        .locator("a.pick-wide", { hasText: "Browser E2E stale finding" })
        .click();
      const pane = adminPage.locator("section.split-view");
      const status = pane.locator('select[name="status"]');
      await status.selectOption("ACKNOWLEDGED");
      await pane
        .locator('input[name="reason"]')
        .first()
        .fill("Browser E2E triage verified");
      await pane.getByRole("button", { name: "Guardar estado" }).click();
      await pane
        .locator("strong")
        .getByText("Visto", { exact: true })
        .waitFor();
      assert.equal(await status.inputValue(), "ACKNOWLEDGED");
    });

    await browserStep(
      t,
      "J1 source page shows the original and its classification",
      pages,
      async () => {
        const j1 = await seedJ1Source(db);
        await adminPage.goto(
          ADMIN_WEB + "/sources/" + encodeURIComponent(fixture.j1SourceId),
        );
        await adminPage
          .getByRole("heading", { level: 1, name: j1.title })
          .waitFor();
        const panel = adminPage.locator("#clasificacion");
        await panel.waitFor();
        const panelText = await panel.innerText();
        assert.match(panelText, /Propuesto, pendiente de revisión/);
        assert.match(panelText, /Decisión 87 %/);
        await panel.locator("q", { hasText: j1.quote }).waitFor();
        const pageLink = panel.getByRole("link", {
          name: "Ver en el original, página 2",
        });
        await pageLink.waitFor();
        const href = (await pageLink.getAttribute("href")) ?? "";
        assert.ok(
          href.startsWith(
            "/api/sources/" +
              encodeURIComponent(fixture.j1SourceId) +
              "/original",
          ),
          "page link targets the original: " + href,
        );
        assert.ok(href.endsWith("#page=2"), "page link opens p. 2: " + href);
      },
    );

    await browserStep(
      t,
      "J3 agent promotion approved by keyboard and found next session",
      pages,
      async () => {
        // An agent records a finding and asks to promote it, as in J3.
        const suffix = randomUUID().slice(0, 8);
        const j3Session = (
          await apiJson("/v1/sessions", {
            method: "POST",
            body: {
              purpose: "Browser J3 promotion " + suffix,
              contextBudget: 4096,
              spaceId: SPACE_ID,
              vaultId: fixture.vaultId,
            },
          })
        ).payload;
        const agent = (
          await apiJson("/v1/sessions/" + j3Session.id + "/agent-processes", {
            method: "POST",
            body: {
              label: "Browser J3 agent",
              durationMinutes: 30,
              allowedActions: [
                "workspace:read",
                "workspace:claim",
                "workspace:event:append",
                "knowledge:read",
                "knowledge:propose",
              ],
            },
          })
        ).payload;
        const j3Claim = (
          await apiJson("/v1/sessions/" + j3Session.id + "/claims", {
            method: "POST",
            token: agent.token,
            body: { workKey: "browser/j3-" + suffix, leaseSeconds: 300 },
          })
        ).payload;
        const finding = (
          await apiJson("/v1/sessions/" + j3Session.id + "/events", {
            method: "POST",
            token: agent.token,
            body: {
              eventType: "FINDING",
              claimId: j3Claim.id,
              fencingToken: j3Claim.fencingToken,
              payload: {
                summary: "Parked deliveries need jitter before retrying.",
              },
            },
          })
        ).payload;
        const findingId = String(finding.id);
        const title = "Browser J3 retry jitter " + suffix;
        const promotedPath = "browser/j3-retry-jitter-" + suffix + ".md";
        const promotion = (
          await apiJson("/v1/sessions/" + j3Session.id + "/promotions", {
            method: "POST",
            token: agent.token,
            body: {
              evidenceEventIds: [findingId],
              summary: "Promote retry jitter",
              changes: [
                {
                  path: promotedPath,
                  content:
                    "---\ntype: rule\nstatus: proposed\nknowledge_layer: project\n---\n# " +
                    title +
                    "\n\nParked webhook deliveries add random jitter to each retry so that they do not retry against one receiver at the same moment.\n",
                  reason: "Promote the jitter finding.",
                },
              ],
            },
          })
        ).payload;

        // The reviewer sees where the proposal came from.
        await adminPage.goto(ADMIN_WEB + "/reviews/" + promotion.reviewId);
        const origin = adminPage.getByRole("region", {
          name: "Propuesta por un agente",
        });
        await origin.waitFor();
        const originText = await origin.innerText();
        assert.match(originText, new RegExp("hallazgo nº " + findingId));
        assert.equal(
          await origin
            .getByRole("link", { name: "sesión de trabajo" })
            .getAttribute("href"),
          "/sessions/" + j3Session.id,
        );

        // Keyboard only: Tab from the top of the page to the reason, type
        // it, Tab to the approve button and press Enter.
        const isFocused = (locator) =>
          locator.evaluate((element) => element === document.activeElement);
        const tabTo = async (locator, label, limit) => {
          for (let presses = 0; presses < limit; presses += 1) {
            if (await isFocused(locator)) return presses;
            await adminPage.keyboard.press("Tab");
          }
          assert.fail("Tab never reached " + label);
        };
        await adminPage.evaluate(() => {
          document.activeElement instanceof HTMLElement &&
            document.activeElement.blur();
          window.scrollTo(0, 0);
        });
        const reason = adminPage.locator('input[name="reason"]').first();
        const approve = adminPage.getByRole("button", {
          name: "Aprobar y publicar",
        });
        await tabTo(reason, "the reason field", 200);
        await adminPage.keyboard.type("Cites the agent finding.");
        await tabTo(approve, "the approve button", 5);
        await adminPage.keyboard.press("Enter");
        await adminPage
          .getByText("Aprobada", { exact: true })
          .first()
          .waitFor();

        // The worker indexes the publication; a new session finds it.
        const { report: drainReport, output: drainOutput } =
          await drainWorker(20_000);
        // The E2E also seeds assurance and connector work that never
        // settles, so the drain ends at its deadline; what matters here is
        // that every index delivery, the publication's included, succeeded.
        assert.ok(
          drainReport?.deliveries?.total > 0 &&
            drainReport.deliveries.nonTerminal === 0 &&
            drainReport.deliveries.quarantined === 0,
          "worker drain: " + drainOutput.slice(-3000),
        );
        const nextSession = (
          await apiJson("/v1/sessions", {
            method: "POST",
            body: {
              purpose: "Browser J3 next session " + suffix,
              contextBudget: 4096,
              spaceId: SPACE_ID,
              vaultId: fixture.vaultId,
            },
          })
        ).payload;
        assert.notEqual(
          nextSession.contextRevisionSetHash,
          j3Session.contextRevisionSetHash,
        );
        await adminPage.goto(
          ADMIN_WEB +
            "/search?q=" +
            encodeURIComponent("retry jitter parked deliveries " + suffix) +
            "&vaultId=" +
            encodeURIComponent(fixture.vaultId),
        );
        // The published document is a visible result linking to it.
        const published = adminPage
          .getByRole("link", { name: new RegExp(suffix) })
          .first();
        await published.waitFor({ timeout: 20_000 });
        assert.match(
          (await published.getAttribute("href")) ?? "",
          /^\/documents\//u,
        );
      },
      // Two sign-ins, a keyboard walk and a publication: allow a loaded host.
      { timeout: 120_000 },
    );

    await browserStep(t, "search as of a date", pages, async () => {
      const searchAt = (asOfDate) =>
        adminPage.goto(
          ADMIN_WEB +
            "/search?q=" +
            encodeURIComponent("retry jitter parked deliveries") +
            "&vaultId=" +
            encodeURIComponent(fixture.vaultId) +
            "&asOfDate=" +
            asOfDate,
        );
      // Today: the knowledge approved so far, stated as such.
      await searchAt(new Date().toISOString().slice(0, 10));
      await adminPage
        .getByText("Resultados según el conocimiento aprobado al")
        .waitFor();
      // Before any publication: said plainly, not an error page.
      await searchAt("2000-01-01");
      await adminPage
        .getByText("No había conocimiento aprobado en esta base")
        .waitFor();
    });

    await browserStep(t, "J1 upload panel", pages, async () => {
      await adminPage.goto(
        ADMIN_WEB + "/ingest?vaultId=" + encodeURIComponent(fixture.vaultId),
      );
      await adminPage.waitForLoadState("networkidle");
      const upload = adminPage.getByRole("region", {
        name: "Subir documentos",
      });
      const vaultSelect = upload.getByLabel("Base de conocimiento");
      assert.equal(await vaultSelect.inputValue(), fixture.vaultId);
      const localOnly = upload.getByRole("checkbox", {
        name: /Solo modelos locales/,
      });
      const noPaid = upload.getByRole("checkbox", {
        name: "Sin proveedores de pago",
      });
      const choose = upload.getByRole("button", { name: "Elegir archivos" });
      await choose.waitFor();
      assert.equal(await choose.isEnabled(), true);
      const focused = (locator) =>
        locator.evaluate((element) => element === document.activeElement);

      await vaultSelect.focus();
      await adminPage.keyboard.press("Tab");
      // The question mark between them explains who may read the files.
      await adminPage
        .getByRole("tooltip")
        .getByText(/no sale/u)
        .waitFor();
      await adminPage.keyboard.press("Tab");
      assert.equal(await focused(localOnly), true, "Tab reaches local-only");
      await adminPage.keyboard.press("Space");
      assert.equal(await localOnly.isChecked(), true);
      await adminPage.keyboard.press("Tab");
      assert.equal(await focused(noPaid), true, "Tab reaches no-paid");
      await adminPage.keyboard.press("Space");
      assert.equal(await noPaid.isChecked(), true);
      await adminPage.keyboard.press("Tab");
      assert.equal(await focused(choose), true, "Tab reaches the file button");
    });

    await browserStep(
      t,
      "J1 uploaded PDF is extracted and its passage highlighted on its page",
      pages,
      async () => {
        // A real upload through the Web into the raw store, extracted by the
        // stack's extractor in a bounded worker drain.
        const marker = randomUUID().slice(0, 8);
        const pdf = textLayerPdf(marker);
        const fileName = "browser-upload-" + marker + ".pdf";
        await adminPage.goto(
          ADMIN_WEB + "/ingest?vaultId=" + encodeURIComponent(fixture.vaultId),
        );
        const upload = adminPage.getByRole("region", {
          name: "Subir documentos",
        });
        const [chooser] = await Promise.all([
          adminPage.waitForEvent("filechooser"),
          upload.getByRole("button", { name: "Elegir archivos" }).click(),
        ]);
        await chooser.setFiles({
          name: fileName,
          mimeType: "application/pdf",
          buffer: pdf,
        });
        const row = upload.locator("li", { hasText: fileName });
        await row.getByText("En cola de procesamiento").waitFor();
        assert.match(
          (await row
            .getByRole("link", { name: "Ver progreso" })
            .getAttribute("href")) ?? "",
          /^\/jobs\//u,
        );

        const { output } = await drainWorker(15_000);
        const extracted = await db.query(
          "select s.id from sources s join source_artifacts a " +
            "on a.source_id=s.id and a.kind='document-artifact' " +
            "where s.vault_id=$1 and s.sha256=$2 limit 1",
          [fixture.vaultId, sha256Bytes(pdf)],
        );
        const sourceId = extracted.rows[0]?.id;
        assert.ok(sourceId, "extracted source: " + output.slice(-3000));

        await adminPage.goto(ADMIN_WEB + "/sources/" + sourceId);
        const fragments = adminPage.getByRole("region", {
          name: "Fragmentos extraídos",
        });
        const located = fragments.getByRole("button", {
          name: new RegExp("página 2, región marcada[^]*jitter " + marker),
        });
        await located.waitFor();
        await located.click();
        assert.equal(await located.getAttribute("aria-pressed"), "true");

        // The page is drawn with the passage's two lines marked, and the
        // caption quotes the passage for readers who do not see the boxes.
        const region = adminPage.locator("figure.source-region");
        await region.waitFor();
        assert.equal(await region.locator(".source-region-box").count(), 2);
        const caption = await region.locator("figcaption").innerText();
        assert.match(caption, /Resaltado en la página 2/u);
        assert.match(caption, new RegExp("jitter " + marker));
        const image = region.getByRole("img", {
          name: "Página 2 del original",
        });
        await adminPage.waitForFunction(
          (element) => element.complete && element.naturalWidth > 0,
          await image.elementHandle(),
          { timeout: 20_000 },
        );
        const box = await region
          .locator(".source-region-box")
          .first()
          .boundingBox();
        const page = await image.boundingBox();
        assert.ok(box && page, "region and page are laid out");
        // 72 pt of a 612 pt page from the left; the first line in the upper
        // fifth of the page.
        assert.ok(
          Math.abs((box.x - page.x) / page.width - 72 / 612) < 0.02,
          "box starts at the text's left margin",
        );
        assert.ok((box.y - page.y) / page.height < 0.25, "box is near the top");

        // Back to the full document at that page.
        await region
          .page()
          .getByRole("button", {
            name: "Ver el documento completo en la página 2",
          })
          .click();
        assert.match(
          (await adminPage.getByTitle(/^Original: /u).getAttribute("src")) ??
            "",
          /#page=2$/u,
        );
      },
      { timeout: 120_000 },
    );

    // Uploads one file through the console's upload panel, as an operator.
    const uploadThroughConsole = async (name, mimeType, buffer) => {
      await adminPage.goto(
        ADMIN_WEB + "/ingest?vaultId=" + encodeURIComponent(fixture.vaultId),
      );
      const upload = adminPage.getByRole("region", {
        name: "Subir documentos",
      });
      const [chooser] = await Promise.all([
        adminPage.waitForEvent("filechooser"),
        upload.getByRole("button", { name: "Elegir archivos" }).click(),
      ]);
      await chooser.setFiles({ name, mimeType, buffer });
      await upload
        .locator("li", { hasText: name })
        .getByText("En cola de procesamiento")
        .waitFor();
    };

    await browserStep(
      t,
      "J1 scanned PDF is read by OCR and its passage highlighted on its page",
      pages,
      async () => {
        // A page rendered to a JPEG and wrapped in a PDF with no text layer.
        const marker = randomUUID().slice(0, 8);
        const words = [...SCAN_WORDS]
          .sort(() => Math.random() - 0.5)
          .slice(0, 3);
        const scanPage = await browser.newPage({
          viewport: { width: 1224, height: 1584 },
        });
        await scanPage.setContent(
          '<body style="margin:144px;font:44px Georgia,serif;color:#111">' +
            "<p>Scanned retry policy</p>" +
            "<p>Deliveries wait for the " +
            words.join(" ") +
            " window.</p></body>",
        );
        const jpeg = await scanPage.screenshot({ type: "jpeg", quality: 92 });
        await scanPage.close();
        const pdf = scannedPdf(jpeg, 1224, 1584, marker);
        const fileName = "browser-scan-" + marker + ".pdf";
        await uploadThroughConsole(fileName, "application/pdf", pdf);

        const { output } = await drainWorker(120_000, {}, 300_000);
        const extracted = await db.query(
          "select s.id,a.extractor from sources s join source_artifacts a " +
            "on a.source_id=s.id and a.kind='document-artifact' " +
            "where s.vault_id=$1 and s.sha256=$2 limit 1",
          [fixture.vaultId, sha256Bytes(pdf)],
        );
        const sourceId = extracted.rows[0]?.id;
        assert.ok(sourceId, "extracted scan: " + output.slice(-3000));

        await adminPage.goto(ADMIN_WEB + "/sources/" + sourceId);
        // The extraction names the adapter that read the scan.
        await adminPage
          .getByRole("heading", {
            level: 3,
            name: new RegExp(extracted.rows[0].extractor),
          })
          .waitFor();
        const fragments = adminPage.getByRole("region", {
          name: "Fragmentos extraídos",
        });
        const located = fragments.getByRole("button", {
          name: new RegExp("página 1, región marcada[^]*" + words.join(" ")),
        });
        await located.waitFor();
        await located.click();
        const region = adminPage.locator("figure.source-region");
        await region.waitFor();
        assert.ok((await region.locator(".source-region-box").count()) >= 1);
        assert.match(
          await region.locator("figcaption").innerText(),
          /Resaltado en la página 1/u,
        );
        const image = region.getByRole("img", {
          name: "Página 1 del original",
        });
        await adminPage.waitForFunction(
          (element) => element.complete && element.naturalWidth > 0,
          await image.elementHandle(),
          { timeout: 20_000 },
        );
        const box = await region
          .locator(".source-region-box")
          .last()
          .boundingBox();
        const page = await image.boundingBox();
        assert.ok(box && page, "region and page are laid out");
        // The words sit 144 px from the left of a 1224 px wide scan.
        assert.ok(
          Math.abs((box.x - page.x) / page.width - 144 / 1224) < 0.03,
          "box starts at the scanned text's left margin",
        );
        return { extractor: extracted.rows[0].extractor };
      },
      { timeout: 360_000 },
    );

    await browserStep(
      t,
      "J1 uploaded document receives a kind proposal from the configured classifier",
      pages,
      async () => {
        const classifier = await classifierModel();
        const rolePath =
          "/v1/spaces/" + SPACE_ID + "/model-roles/DOCUMENT_CLASSIFIER";
        try {
          await apiJson(rolePath, {
            method: "PUT",
            body: {
              providerKind: "OLLAMA_LOCAL",
              model: classifier.model,
              modelDigest: classifier.modelDigest,
              baseUrl: classifier.baseUrl,
              timeoutMs: 300_000,
            },
          });
          const marker = randomUUID().slice(0, 8);
          const decision =
            "We will queue outbound webhooks in PostgreSQL and retry them " +
            "with exponential backoff.";
          const markdown =
            "# Decision " +
            marker +
            ": queue outbound webhooks in PostgreSQL\n\n" +
            "Status: accepted\n\n" +
            "## Context\n\n" +
            "Webhook deliveries are lost when a receiver is down, and the " +
            "team has no broker to operate.\n\n" +
            "## Decision\n\n" +
            decision +
            "\n\n## Consequences\n\n" +
            "Deliveries survive restarts; the database carries the queue load.\n";
          const fileName = "browser-decision-" + marker + ".md";
          await uploadThroughConsole(
            fileName,
            "text/markdown",
            Buffer.from(markdown, "utf8"),
          );
          // The drain extracts the upload; the classification pass follows it.
          const { output } = await drainWorker(
            60_000,
            { AKP_SOURCE_ANALYSIS_RUN_ONCE: "true" },
            classifier.standIn ? 180_000 : 600_000,
          );
          const stored = await db.query(
            "select s.id,c.outcome,c.model,c.selected from sources s " +
              "join source_classifications c on c.source_id=s.id " +
              "where s.vault_id=$1 and s.sha256=$2 " +
              "order by c.classified_at desc limit 1",
            [fixture.vaultId, sha256Bytes(Buffer.from(markdown, "utf8"))],
          );
          const proposal = stored.rows[0];
          assert.ok(proposal, "classified source: " + output.slice(-3000));
          assert.equal(proposal.model, classifier.model);
          assert.equal(proposal.outcome, "CLASSIFIED");
          assert.ok(proposal.selected.includes("decision"), proposal.selected);

          await adminPage.goto(ADMIN_WEB + "/sources/" + proposal.id);
          const panel = adminPage.locator("#clasificacion");
          await panel.waitFor();
          const panelText = await panel.innerText();
          assert.match(panelText, /Propuesto, pendiente de revisión/u);
          assert.match(panelText, /Decisión \d+ %/u);
          assert.ok(panelText.includes(classifier.model), panelText);
          // The label's passage is a verbatim quote from the uploaded file.
          const quote = await panel.locator("q").first().innerText();
          assert.ok(quote.length > 10 && markdown.includes(quote), quote);
          return {
            classifierModel: classifier.model,
            classifierStandIn: classifier.standIn,
            selected: proposal.selected,
          };
        } finally {
          await apiJson(rolePath, { method: "DELETE" }).catch(() => undefined);
          await classifier.close();
        }
      },
      { timeout: 720_000 },
    );

    await browserStep(
      t,
      "team policies show both self-approval rules and save a decision",
      pages,
      async () => {
        await adminPage.goto(
          ADMIN_WEB +
            "/admin/team-policies?vaultId=" +
            encodeURIComponent(fixture.vaultId),
        );
        const reviews = adminPage.getByRole("region", { name: "Revisiones" });
        const card = (label) =>
          reviews.locator(".card", {
            has: adminPage.getByText(label, { exact: true }),
          });
        const agentSelf = card(
          "Un agente aprueba propuestas de su propio lado",
        );
        const personSelf = card("Una persona aprueba sus propias propuestas");
        await agentSelf.waitFor();
        await personSelf.waitFor();
        assert.match(await agentSelf.innerText(), /ADVERTENCIA/u);
        assert.match(
          await personSelf.innerText(),
          /Ajuste actual: Permitir \(por defecto\)/u,
        );
        assert.match(
          await personSelf.getByRole("note").innerText(),
          /Antes de denegarla/u,
        );
        await personSelf.getByLabel("Decisión").first().selectOption("DENY");
        await personSelf
          .getByRole("button", { name: "Guardar" })
          .first()
          .click();
        await adminPage.waitForURL(/result=/u);
        const saved = card("Una persona aprueba sus propias propuestas");
        assert.match(await saved.innerText(), /Ajuste actual: Denegar/u);
        await saved
          .getByRole("button", { name: "Volver al valor por defecto" })
          .click();
        await card("Una persona aprueba sus propias propuestas")
          .getByText(/Ajuste actual: Permitir \(por defecto\)/u)
          .waitFor();
      },
    );

    await browserStep(
      t,
      "the header fits a 320 px screen and the menu button is named by its text",
      pages,
      async () => {
        const narrow = await adminPage.context().newPage();
        try {
          await narrow.setViewportSize({ width: 320, height: 640 });
          for (const route of [
            "/",
            "/reviews",
            "/admin/team-policies",
            "/admin/team",
            "/admin/audit",
            "/sources",
            "/search",
          ]) {
            await narrow.goto(ADMIN_WEB + route);
            await narrow.waitForLoadState("networkidle");
            const overflow = await narrow.evaluate(() => {
              const header = document.querySelector(".shell-topbar");
              return {
                page:
                  document.documentElement.scrollWidth -
                  document.documentElement.clientWidth,
                header: header ? header.scrollWidth - header.clientWidth : 0,
              };
            });
            assert.deepEqual(overflow, { page: 0, header: 0 }, route);
          }
          const menu = narrow.getByRole("button", { name: "Menú" });
          await menu.click();
          await narrow
            .getByRole("dialog", { name: "Navegación" })
            .waitFor({ state: "visible" });
        } finally {
          await narrow.close();
        }
      },
    );

    await browserStep(
      t,
      "J4 operator revokes an agent in the Web and its token stops working",
      pages,
      async () => {
        const suffix = randomUUID().slice(0, 8);
        const label = "Browser J4 agent " + suffix;
        const j4Session = (
          await apiJson("/v1/sessions", {
            method: "POST",
            body: {
              purpose: "Browser J4 revocation " + suffix,
              contextBudget: 4096,
              spaceId: SPACE_ID,
              vaultId: fixture.vaultId,
            },
          })
        ).payload;
        const agent = (
          await apiJson("/v1/sessions/" + j4Session.id + "/agent-processes", {
            method: "POST",
            body: {
              label,
              durationMinutes: 30,
              allowedActions: [
                "workspace:read",
                "workspace:claim",
                "knowledge:read",
              ],
            },
          })
        ).payload;
        // Before revocation the agent reads its session and claims work.
        await apiJson("/v1/sessions/" + j4Session.id + "/state", {
          token: agent.token,
        });

        await adminPage.goto(
          ADMIN_WEB +
            "/admin/team?vaultId=" +
            encodeURIComponent(fixture.vaultId),
        );
        const agents = adminPage.getByRole("region", { name: "Agentes" });
        const row = agents.locator("tbody.item", { hasText: label });
        await row.waitFor();
        await row.getByRole("button", { name: "Revocar agente" }).click();
        await row.getByRole("button", { name: "Sí, revocar" }).click();
        // It leaves the active agents and is named among the ended ones.
        await agents
          .locator(".ended summary", { hasText: label })
          .getByText(/revocado/u)
          .waitFor();
        assert.equal(
          await row.getByRole("button", { name: "Revocar agente" }).count(),
          0,
        );

        // The same token is refused on every channel it reached before.
        const refused = async (pathname, init = {}) => {
          const response = await fetch(API_URL + pathname, {
            ...init,
            headers: {
              authorization: "Bearer " + agent.token,
              ...(init.body ? { "content-type": "application/json" } : {}),
              "idempotency-key": "browser-" + randomUUID(),
            },
            signal: AbortSignal.timeout(15_000),
          });
          assert.ok(
            [401, 403].includes(response.status),
            pathname + " after revocation returned " + response.status,
          );
        };
        await refused("/v1/sessions/" + j4Session.id + "/state");
        await refused("/v1/sessions/" + j4Session.id + "/claims", {
          method: "POST",
          body: JSON.stringify({ workKey: "browser/j4-" + suffix }),
        });
        await refused("/v1/search", {
          method: "POST",
          body: JSON.stringify({
            query: "retry jitter",
            vaultId: fixture.vaultId,
          }),
        });
      },
    );

    await browserStep(
      t,
      "operator pages meet WCAG 2.2 AA",
      pages,
      async () => {
        const operatorPages = [
          "/",
          "/ask",
          "/search",
          "/sources",
          "/ingest",
          "/reviews",
          "/knowledge-bases",
          "/knowledge-bases/" + fixture.vaultId + "?tab=settings",
          "/decisions",
          "/sessions/" + session.id,
          "/jobs",
          "/admin/models",
          "/admin/connectors",
          "/admin/assurance",
          "/admin/team-policies?vaultId=" + fixture.vaultId,
          "/admin/team?vaultId=" + fixture.vaultId,
          "/admin/health",
          "/admin/audit",
          "/admin/spaces",
          "/admin/profiles",
          "/admin/ticket-write-back",
          "/evals",
          "/graph",
          "/author",
          "/agents",
          "/getting-started",
          "/reviews/" + reviewId,
          "/sources/" + fixture.j1SourceId,
        ];
        const report = [];
        for (const route of operatorPages) {
          await adminPage.goto(ADMIN_WEB + route);
          await adminPage.waitForLoadState("networkidle");
          const { violations } = await new AxeBuilder({ page: adminPage })
            .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
            .analyze();
          report.push({
            route,
            violations: violations.map((violation) => ({
              id: violation.id,
              impact: violation.impact,
              help: violation.help,
              nodes: violation.nodes.length,
              targets: violation.nodes
                .slice(0, 3)
                .map((node) => node.target.join(" ")),
            })),
          });
          await screenshot(adminPage, "page" + route);
        }
        await writeFile(
          path.join(REPORT_DIR, "accessibility.json"),
          JSON.stringify(report, null, 2),
          "utf8",
        );
        const blocking = report.flatMap(({ route, violations }) =>
          violations
            .filter((violation) =>
              ["critical", "serious"].includes(violation.impact ?? ""),
            )
            .map((violation) => route + " " + violation.id),
        );
        assert.deepEqual(blocking, []);
      },
      // An axe scan per page, twenty-eight pages.
      { timeout: 360_000 },
    );
  } finally {
    await writeFile(
      path.join(REPORT_DIR, "browser-e2e.json"),
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          fixture: {
            vaultId: fixture.vaultId,
            connectorId: fixture.connectorId,
            assuranceFindingId: fixture.assuranceFindingId,
          },
          results,
        },
        null,
        2,
      ),
      "utf8",
    ).catch(() => undefined);

    if (browser) await browser.close().catch(() => undefined);
    if (databaseConnected) {
      // The J1 source's classifications cascade with it.
      await db
        .query("delete from source_artifacts where source_id=$1", [
          fixture.j1SourceId,
        ])
        .catch(() => undefined);
      await db
        .query("delete from sources where id=$1", [fixture.j1SourceId])
        .catch(() => undefined);
      await db
        .query("delete from context_fabric_peers where id=$1", [
          fixture.federationPeerId,
        ])
        .catch(() => undefined);
      await db.query(
        "update source_connector_registrations " +
          "set state='DISABLED',updated_at=now() where id=$1",
        [fixture.connectorId],
      );
    }
    await db.end().catch(() => undefined);
    for (const child of children.reverse()) {
      await stopService(child);
    }
    if (apiWasSpawned) {
      console.log("[browser-e2e] disposable API stopped");
    }
  }
});
