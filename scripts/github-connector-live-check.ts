/**
 * Live check of the read-only GitHub provider-pull adapter against a sandbox
 * repository, through the product's shared provider sync on a disposable
 * database.
 *
 * The fine-grained token is read from the AKP_GITHUB_CREDENTIAL environment
 * variable (the connector stores only that name, never the value) and is
 * never printed. AKP_GITHUB_REPOSITORY names the owner/repo list
 * (comma-separated). Issue titles are printed only with --show-titles.
 *
 * Usage (one sync per run; perform the provider-side scenario between runs):
 *   tsx scripts/github-connector-live-check.ts \
 *     --admin-database-url postgres://USER:PASS@HOST:PORT/postgres \
 *     --database akp_test_github_live [--create] [--recheck-now] [--drop]
 */
import "dotenv/config";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import {
  Postgres,
  registerSourceConnector,
} from "../packages/postgres/src/index.js";
import { syncProviderSourceConnector } from "../apps/worker/src/provider-source-sync.js";

const CREDENTIAL_REF = "AKP_GITHUB_CREDENTIAL";
const REPOSITORY_ENV = "AKP_GITHUB_REPOSITORY";
const CONNECTOR_KEY = "github-live-check";
const DISPOSABLE = /(?:^|[_-])(test|e2e|ci|bench|benchmark)(?:$|[_-])/iu;
const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/u;
const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/u;

function parseArguments(argv: string[]) {
  const flags = new Set([
    "--create",
    "--drop",
    "--recheck-now",
    "--show-titles",
  ]);
  const values = new Set(["--admin-database-url", "--database"]);
  const options: Record<string, string | boolean> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]!;
    if (flags.has(flag)) {
      options[flag] = true;
      continue;
    }
    if (!values.has(flag))
      throw new Error(`LIVE_CHECK_ARGUMENT_INVALID:${flag}`);
    const value = argv[++index];
    if (!value || value.startsWith("--")) {
      throw new Error(`LIVE_CHECK_ARGUMENT_VALUE_REQUIRED:${flag}`);
    }
    options[flag] = value;
  }
  const adminUrl = options["--admin-database-url"];
  const database = options["--database"];
  if (typeof adminUrl !== "string" || typeof database !== "string") {
    throw new Error("LIVE_CHECK_REQUIRES --admin-database-url AND --database");
  }
  if (!IDENTIFIER.test(database) || !DISPOSABLE.test(database)) {
    throw new Error(
      "LIVE_CHECK_DATABASE_NOT_DISPOSABLE: use a lowercase name containing _test_, _e2e_ or _ci_",
    );
  }
  return {
    adminUrl,
    database,
    create: options["--create"] === true,
    drop: options["--drop"] === true,
    recheckNow: options["--recheck-now"] === true,
    showTitles: options["--show-titles"] === true,
  };
}

function databaseUrl(adminUrl: string, database: string): string {
  const url = new URL(adminUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

async function withAdmin<T>(
  adminUrl: string,
  action: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    return await action(client);
  } finally {
    await client.end();
  }
}

async function ensureFixture(db: Postgres, repositories: string[]) {
  const existing = await db.pool.query<{ id: string }>(
    "select id from source_connector_registrations where connector_key=$1",
    [CONNECTOR_KEY],
  );
  if (existing.rows[0]) return existing.rows[0].id;
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  const vaultId = randomUUID();
  await db.pool.query(
    "insert into organizations(id,slug,name) values($1,$2,$3)",
    [
      organizationId,
      `github-live-${organizationId.slice(0, 8)}`,
      "GitHub live check",
    ],
  );
  await db.pool.query(
    `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
     values($1,$2,$3,$4,'PRIVATE',$5)`,
    [
      spaceId,
      organizationId,
      `github-live-${spaceId.slice(0, 8)}`,
      "GitHub live check",
      `live/${spaceId}`,
    ],
  );
  await db.pool.query(
    `insert into vaults(id,space_id,canonical_path,name,read_only,current_revision,vault_key,local_path)
     values($1,$2,$3,$4,true,'rev-1',$5,$3)`,
    [
      vaultId,
      spaceId,
      `live/github/${vaultId}`,
      "GitHub live check",
      `github-live-${vaultId}`,
    ],
  );
  // The same descriptor and configuration the provider registration route
  // stores for a GitHub connector.
  const connector = await registerSourceConnector(db, {
    spaceId,
    vaultId,
    connectorKey: CONNECTOR_KEY,
    sourceSystem: "github",
    publicKeyPem: null,
    connectorMode: "PROVIDER_PULL",
    credentialRef: CREDENTIAL_REF,
    providerConfig: { repositories, authorizationScheme: "BEARER" },
    descriptor: {
      schemaVersion: 1,
      sourceSystem: "github",
      objectTypes: ["ISSUE", "PULL_REQUEST"],
      incremental: { cursor: true, webhook: false },
      permissionFidelity: "SOURCE_ACL_MAPPED",
      replication: "REFERENCE",
      dataResidency: "EXTERNAL",
      attachments: { supported: false },
      rateLimit: { kind: "DECLARED", requestsPerMinute: 80 },
      checkpointModel: "OPAQUE_CURSOR",
      deletionPropagation: "TOMBSTONE",
      sourceVersioning: true,
      freshnessSlaSeconds: 300,
      contentTrust: "UNTRUSTED_EXTERNAL",
      writeBack: "NONE",
    },
  });
  return String(connector.id);
}

const options = parseArguments(process.argv.slice(2));
if (!process.env[CREDENTIAL_REF]?.trim()) {
  throw new Error(`LIVE_CHECK_CREDENTIAL_UNAVAILABLE: set ${CREDENTIAL_REF}`);
}
const repositories = (process.env[REPOSITORY_ENV] ?? "")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);
if (
  repositories.length === 0 ||
  repositories.some((value) => !REPOSITORY.test(value))
) {
  throw new Error(
    `LIVE_CHECK_REPOSITORY_INVALID: set ${REPOSITORY_ENV}=owner/repo`,
  );
}
const normalizedRepositories = repositories.map((value) => value.toLowerCase());
const targetUrl = databaseUrl(options.adminUrl, options.database);

if (options.create) {
  const exists = await withAdmin(options.adminUrl, async (client) => {
    const result = await client.query(
      "select 1 from pg_database where datname=$1",
      [options.database],
    );
    if (result.rowCount === 0)
      await client.query(`create database ${options.database}`);
    return result.rowCount !== 0;
  });
  console.log(`database: ${exists ? "reused" : "created"}`);
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const migrated = spawnSync(
    process.execPath,
    ["--import", "tsx", path.join(root, "scripts", "migrate.ts")],
    {
      cwd: root,
      env: { ...process.env, DATABASE_URL: targetUrl },
      stdio: ["ignore", "ignore", "inherit"],
    },
  );
  if (migrated.status !== 0) throw new Error("LIVE_CHECK_MIGRATION_FAILED");
  console.log("migrations: applied");
}

const db = new Postgres(targetUrl);
try {
  const connectorId = await ensureFixture(db, normalizedRepositories);
  if (options.recheckNow) {
    // Disposable database only: make every projection due for a point read
    // instead of waiting out the 15-minute recheck spacing.
    await db.pool.query(
      "update source_connector_objects set provider_last_checked_at=null where connector_id=$1",
      [connectorId],
    );
  }
  const before = await db.pool.query<{ value: string | null }>(
    "select provider_checkpoint_value value from source_connector_checkpoints where connector_id=$1",
    [connectorId],
  );
  const result = await syncProviderSourceConnector(db, connectorId);
  const after = await db.pool.query<{
    value: string | null;
    health: string | null;
    error: string | null;
  }>(
    `select provider_checkpoint_value value,provider_health health,
            provider_last_error_code error
       from source_connector_checkpoints where connector_id=$1`,
    [connectorId],
  );
  console.log(
    JSON.stringify(
      {
        repositories: normalizedRepositories.length,
        sync: result,
        checkpoint: {
          before: before.rows[0]?.value ?? null,
          after: after.rows[0]?.value ?? null,
          health: after.rows[0]?.health ?? null,
          lastErrorCode: after.rows[0]?.error ?? null,
        },
      },
      null,
      2,
    ),
  );
  const objects = await db.pool.query<{
    object_id: string;
    object_type: string;
    lifecycle: string;
    source_version: string;
    title: string | null;
    content: string | null;
    status: string | null;
    visibility: string | null;
  }>(
    `select object_id,object_type,lifecycle,source_version,title,content,
            metadata->>'status' status,
            metadata->>'repositoryVisibility' visibility
       from source_connector_objects
      where connector_id=$1
      order by object_id`,
    [connectorId],
  );
  const digest = (value: string | null) =>
    value === null
      ? null
      : createHash("sha256").update(value).digest("hex").slice(0, 12);
  console.table(
    objects.rows.map((row) => ({
      object: row.object_id,
      type: row.object_type,
      lifecycle: row.lifecycle,
      status: row.status,
      visibility: row.visibility,
      version: row.source_version,
      title: options.showTitles ? row.title : digest(row.title),
      contentChars: row.content?.length ?? 0,
    })),
  );
} finally {
  await db.close();
}

if (options.drop) {
  await withAdmin(options.adminUrl, (client) =>
    client.query(`drop database if exists ${options.database} with (force)`),
  );
  console.log("database: dropped");
}
