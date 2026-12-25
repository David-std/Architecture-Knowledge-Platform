import "dotenv/config";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { Command } from "commander";
import {
  Postgres,
  SPACE_MEMBER_ROLES,
  addSpaceMember,
  applySchemaMigrations,
  findUserIdByEmail,
  grantVaultMembership,
  hashPassword,
  linkUserIdentity,
  passwordPolicyViolations,
  provisionConfiguredApiToken,
  reconcileEventQuarantine,
  reconcileFailedIngest,
  setLocalAccountPassword,
  type SpaceMemberRole,
} from "@akp/postgres";
import {
  importVaultReadOnly,
  inspectVault,
  latestImportStatus,
  renderImportReport,
} from "@akp/vault-importer";
import {
  OperatorGuardError,
  resolveOperatorDatabase,
} from "./database-guard.js";
import { renderDoctorReport, runDoctor } from "./doctor.js";
import { readImportProfile, writeImportReport } from "./import-report.js";
import {
  INGEST_DISPOSITIONS,
  QUARANTINE_DISPOSITIONS,
  parseDisposition,
  parseEvidenceObject,
} from "./reconciliation-input.js";
import { PasswordInputError, readNewPassword } from "./password-input.js";
import { configuredTokenProvisioning } from "./token-provisioning.js";
import {
  DEFAULT_DRAFT_PRUNE_LIMIT,
  checkManagedRepository,
  configuredManagedRepository,
  maintainManagedRepository,
  repairManagedRepository,
} from "./repository-maintenance.js";

/**
 * `akp-operator` is the node operator's entry point for work that needs the
 * node's own database or filesystem: schema migration, bootstrap token
 * provisioning, local account passwords and identity links, read-only vault
 * import, membership bootstrap, terminal reconciliation, managed repository
 * maintenance and doctor diagnostics. Everything else goes through the
 * authenticated HTTP API with the `akp` client.
 */
const program = new Command()
  .name("akp-operator")
  .description(
    "Architecture Knowledge Platform node operator commands (direct database access)",
  )
  .version("0.1.0")
  .option(
    "--allow-remote-database",
    "Act on a DATABASE_URL host other than this node's loopback database",
    false,
  )
  .addHelpText(
    "after",
    [
      "",
      "These commands use DATABASE_URL and bypass API authorization. Run them on the node",
      "itself. Client work (search, context, ingest, reviews, vault registration) uses 'akp'",
      "with AKP_API_URL + AKP_API_TOKEN instead.",
    ].join("\n"),
  );

function databaseTarget() {
  return resolveOperatorDatabase(process.env, {
    allowRemoteDatabase: Boolean(
      program.opts<{ allowRemoteDatabase?: boolean }>().allowRemoteDatabase,
    ),
  });
}

async function withDatabase<T>(
  operation: (db: Postgres) => Promise<T>,
): Promise<T> {
  const db = new Postgres(databaseTarget().databaseUrl);
  try {
    return await operation(db);
  } finally {
    await db.close();
  }
}

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

const databaseCommands = program
  .command("db")
  .description("Database schema maintenance");

databaseCommands
  .command("migrate")
  .description("Apply pending append-only migrations under an advisory lock")
  .option(
    "--migrations-dir <path>",
    "Directory of append-only SQL migrations",
    "db/migrations",
  )
  .action(async (options: { migrationsDir: string }) => {
    await applySchemaMigrations({
      databaseUrl: databaseTarget().databaseUrl,
      migrationsDirectory: path.resolve(options.migrationsDir),
      log: (message) => console.log(message),
      warn: (message) => console.warn(message),
    });
  });

const token = program
  .command("token")
  .description("Bootstrap API credential provisioning");

token
  .command("provision")
  .description(
    "Store the hash and explicit scopes of AKP_API_TOKEN for the local administrator",
  )
  .action(async () => {
    const target = databaseTarget();
    const provisioning = configuredTokenProvisioning(process.env);
    const db = new Postgres(target.databaseUrl);
    try {
      await provisionConfiguredApiToken(db, provisioning);
    } finally {
      await db.close();
    }
    console.log(
      JSON.stringify({
        status: "PROVISIONED",
        tokenHashPrefix: provisioning.tokenHash.slice(0, 12),
        scopes: provisioning.scopes,
      }),
    );
  });

const user = program
  .command("user")
  .description("Web console sign-in for people on this node");

user
  .command("add")
  .description(
    "Add a person to a space with a role, creating their account when the e-mail is new. Grant vault access with `vault grant-access` and set a password with `user set-password`.",
  )
  .requiredOption("--email <email>", "The person's e-mail address")
  .requiredOption("--name <name>", "Display name shown in the console")
  .requiredOption("--space-id <uuid>", "Space the person joins")
  .option(
    "--role <role>",
    `Space role: ${SPACE_MEMBER_ROLES.join(", ")}`,
    "CONTRIBUTOR",
  )
  .action(
    async (options: {
      email: string;
      name: string;
      spaceId: string;
      role: string;
    }) => {
      const role = options.role.toUpperCase() as SpaceMemberRole;
      if (!SPACE_MEMBER_ROLES.includes(role))
        throw new PasswordInputError(
          `Unknown role ${options.role}; use one of ${SPACE_MEMBER_ROLES.join(", ")}.`,
        );
      const result = await withDatabase((db) =>
        addSpaceMember(db, {
          email: options.email,
          displayName: options.name,
          spaceId: options.spaceId,
          role,
        }),
      );
      printJson({
        status: result.membershipCreated ? "ADDED" : "ALREADY_MEMBER",
        ...result,
      });
    },
  );

user
  .command("set-password")
  .description(
    "Set a person's local Web console password (prompted, or the first line of piped stdin; never an argument). Revokes their open Web sessions.",
  )
  .requiredOption("--email <email>", "E-mail address of an existing user")
  .action(async (options: { email: string }) => {
    const password = await readNewPassword();
    const violations = passwordPolicyViolations(password, {
      email: options.email,
    });
    if (violations.length)
      throw new PasswordInputError(
        `Password refused: ${violations.join(", ")}. Use at least 12 characters (a passphrase works well), not a common password and not your e-mail name.`,
      );
    const result = await withDatabase(async (db) =>
      setLocalAccountPassword(db, {
        email: options.email,
        passwordHash: await hashPassword(password),
      }),
    );
    if (!result)
      throw new PasswordInputError(`No user with e-mail ${options.email}.`);
    printJson({
      status: "PASSWORD_SET",
      userId: result.userId,
      email: result.email,
      revokedWebSessions: result.revokedWebSessions,
    });
  });

user
  .command("link-oidc")
  .description(
    "Bind an identity provider subject to an existing user, for teams whose provider does not assert a verified e-mail in an allowed domain",
  )
  .requiredOption("--email <email>", "E-mail address of an existing user")
  .requiredOption("--issuer <url>", "Issuer exactly as AKP_OIDC_ISSUER")
  .requiredOption("--subject <sub>", "The person's `sub` claim at the issuer")
  .action(
    async (options: { email: string; issuer: string; subject: string }) => {
      const result = await withDatabase(async (db) => {
        const userId = await findUserIdByEmail(db, options.email);
        if (!userId)
          throw new PasswordInputError(`No user with e-mail ${options.email}.`);
        return {
          userId,
          link: await linkUserIdentity(db, {
            issuer: options.issuer,
            subject: options.subject,
            userId,
          }),
        };
      });
      if (result.link.userId !== result.userId)
        throw new PasswordInputError(
          "That subject is already bound to another user; it was not moved.",
        );
      printJson({
        status: result.link.created ? "LINKED" : "ALREADY_LINKED",
        userId: result.userId,
        issuer: options.issuer,
        subject: options.subject,
      });
    },
  );

const vault = program
  .command("vault")
  .description("Read-only vault import and access bootstrap on this node");

vault
  .command("import")
  .requiredOption("--vault-path <path>", "Path to the existing knowledge vault")
  .requiredOption("--space-id <uuid>", "Authorized space UUID")
  .option("--vault-key <key>", "Stable VaultRegistry key")
  .option("--eval-pack <name>", "Evaluation pack", "generic")
  .option(
    "--import-profile <path>",
    "Optional JSON profile containing vault-specific curation conventions",
  )
  .option(
    "--read-only",
    "Acknowledge that the source vault must remain read-only",
  )
  .option("--report-dir <path>", "Report directory", "reports/migration")
  .action(
    async (options: {
      vaultPath: string;
      readOnly?: boolean;
      reportDir: string;
      spaceId: string;
      vaultKey?: string;
      evalPack: string;
      importProfile?: string;
    }) => {
      if (!options.readOnly) {
        throw new Error(
          "The initial vault import is restricted to --read-only.",
        );
      }
      const reportDir = path.resolve(options.reportDir);
      await mkdir(reportDir, { recursive: true });
      const reportPath = path.join(reportDir, "vault-import-latest.md");
      const result = await withDatabase((db) =>
        importVaultReadOnly(db, options.vaultPath, {
          spaceId: options.spaceId,
          reportPath,
          ...(options.vaultKey ? { vaultKey: options.vaultKey } : {}),
          evalPack: options.evalPack,
          ...(options.importProfile
            ? { profile: readImportProfile(options.importProfile) }
            : {}),
        }),
      );
      const reportPersisted = writeImportReport(
        reportPath,
        renderImportReport(result),
      );
      printJson({
        runId: result.runId,
        vaultId: result.vaultId,
        status: result.status,
        revision: result.revision,
        readOnly: true,
        metrics: result.metrics,
        issueCount: result.issues.length,
        reportPath,
        reportPersisted,
      });
    },
  );

vault
  .command("status")
  .description("Latest import run for a canonical vault path on this node")
  .option("--vault-path <path>", "Limit status to one canonical vault path")
  .action(async (options: { vaultPath?: string }) => {
    const result = await withDatabase((db) =>
      latestImportStatus(db, options.vaultPath),
    );
    printJson(result ?? { status: "NEVER_IMPORTED" });
  });

vault
  .command("diff")
  .description("Compare a vault on disk with its last imported revision")
  .requiredOption("--vault-path <path>", "Path to the existing knowledge vault")
  .action(async (options: { vaultPath: string }) => {
    const current = await inspectVault(options.vaultPath);
    const previous = await withDatabase((db) =>
      latestImportStatus(db, options.vaultPath),
    );
    const previousRevision =
      previous && typeof previous.revision === "string"
        ? previous.revision
        : null;
    printJson({
      changed: previousRevision !== current.revision,
      importedRevision: previousRevision,
      currentRevision: current.revision,
      metrics: current.metrics,
    });
  });

vault
  .command("grant-access")
  .description("Grant a principal access to a vault on this node")
  .requiredOption("--user-id <uuid>", "Principal receiving access")
  .requiredOption("--vault-id <uuid>", "Vault the principal may reach")
  .option("--role <role>", "Vault role whose permissions are granted", "VIEWER")
  .option(
    "--path-prefix <path>",
    "Restrict access to a subtree; omit for the whole vault",
  )
  .action(
    async (options: {
      userId: string;
      vaultId: string;
      role: string;
      pathPrefix?: string;
    }) => {
      // Importing a vault does not grant anyone access to it: vault membership
      // is deliberately separate from space membership. A node serving a team
      // needs an operator surface for that, or a freshly imported corpus stays
      // unreachable through every authorized surface, including its own web app.
      const membership = await withDatabase((db) =>
        grantVaultMembership(db, {
          userId: options.userId,
          vaultId: options.vaultId,
          role: options.role,
          pathPrefix: options.pathPrefix ?? null,
        }),
      );
      printJson({
        status: "GRANTED",
        userId: membership.userId,
        vaultId: membership.vaultId,
        role: membership.role,
        pathPrefix: membership.pathPrefix,
        permissions: membership.permissions,
      });
    },
  );

const reconcile = program
  .command("reconcile")
  .description("Append audited dispositions for terminal operational residue");

reconcile
  .command("quarantine")
  .requiredOption("--event-id <uuid>", "Quarantined outbox event UUID")
  .requiredOption("--consumer <name>", "Outbox consumer name")
  .requiredOption("--disposition <kind>", QUARANTINE_DISPOSITIONS.join(", "))
  .requiredOption(
    "--actor <identity>",
    "Operator identity recorded in the audit trail",
  )
  .requiredOption(
    "--reason <text>",
    "Why this terminal disposition is justified",
  )
  .requiredOption(
    "--evidence <json>",
    "Bounded JSON evidence for the disposition",
  )
  .option("--environment <name>", "Operational environment label", "default")
  .action(
    async (options: {
      eventId: string;
      consumer: string;
      disposition: string;
      actor: string;
      reason: string;
      evidence: string;
      environment: string;
    }) => {
      const disposition = parseDisposition(
        QUARANTINE_DISPOSITIONS,
        options.disposition,
        "quarantine",
      );
      const evidence = parseEvidenceObject(options.evidence);
      printJson(
        await withDatabase((db) =>
          reconcileEventQuarantine(db, {
            eventId: options.eventId,
            consumerName: options.consumer,
            environment: options.environment,
            disposition,
            actor: options.actor,
            rationale: options.reason,
            evidence,
          }),
        ),
      );
    },
  );

reconcile
  .command("ingest")
  .requiredOption("--job-id <uuid>", "Failed ingest job UUID")
  .requiredOption("--disposition <kind>", INGEST_DISPOSITIONS.join(", "))
  .requiredOption(
    "--actor <identity>",
    "Operator identity recorded in the audit trail",
  )
  .requiredOption(
    "--reason <text>",
    "Why this terminal disposition is justified",
  )
  .requiredOption(
    "--evidence <json>",
    "Bounded JSON evidence for the disposition",
  )
  .option("--environment <name>", "Operational environment label", "default")
  .action(
    async (options: {
      jobId: string;
      disposition: string;
      actor: string;
      reason: string;
      evidence: string;
      environment: string;
    }) => {
      const disposition = parseDisposition(
        INGEST_DISPOSITIONS,
        options.disposition,
        "ingest",
      );
      const evidence = parseEvidenceObject(options.evidence);
      printJson(
        await withDatabase((db) =>
          reconcileFailedIngest(db, {
            jobId: options.jobId,
            environment: options.environment,
            disposition,
            actor: options.actor,
            rationale: options.reason,
            evidence,
          }),
        ),
      );
    },
  );

function positiveInteger(name: string, value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`${name} must be a non-negative integer`);
  }
  return parsed;
}

const repository = program
  .command("repository")
  .description(
    "Managed Git repository health, maintenance (draft pruning and gc) and repair",
  )
  .option(
    "--repository <path>",
    "Managed repository path (default: AKP_MANAGED_REPO)",
  );

function repositoryPath(): string {
  const selected = repository.opts<{ repository?: string }>().repository;
  return selected ? path.resolve(selected) : configuredManagedRepository();
}

repository
  .command("check")
  .description(
    "Inspect the repository on disk: refs, objects, HEAD and gc.pid. Exits 1 when damaged or busy",
  )
  .action(async () => {
    const health = await checkManagedRepository(repositoryPath());
    printJson(health);
    if (health.status === "DAMAGED" || health.status === "BUSY") {
      process.exitCode = 1;
    }
  });

repository
  .command("maintain")
  .description(
    "Remove committed legacy draft worktrees and draft branches no review or ingest job needs, then gc, while no draft or publication runs",
  )
  .option(
    "--prune-limit <count>",
    "Most draft branches removed in this run",
    String(DEFAULT_DRAFT_PRUNE_LIMIT),
  )
  .option("--gc-timeout-ms <ms>", "Kill gc after this long", "1800000")
  .action(async (options: { pruneLimit: string; gcTimeoutMs: string }) => {
    const result = await withDatabase((db) =>
      maintainManagedRepository(db, repositoryPath(), {
        pruneLimit: positiveInteger("--prune-limit", options.pruneLimit),
        gcTimeoutMs: positiveInteger("--gc-timeout-ms", options.gcTimeoutMs),
      }),
    );
    printJson({
      status: "MAINTAINED",
      legacyWorktreesDetached: result.legacyWorktrees.detached.length,
      legacyWorktreesKept: result.legacyWorktrees.kept,
      legacyWorktreesRemaining: result.legacyWorktrees.remaining,
      draftsRemoved: result.draftsPruned.removed.length,
      draftsRetained: result.draftsPruned.retained,
      draftsRemaining: result.draftsPruned.remaining,
      gc: result.gc,
      health: result.health,
    });
  });

repository
  .command("repair")
  .description(
    "Recreate missing refs directories and remove a stale gc.pid left by an interrupted gc",
  )
  .action(async () => {
    const health = await withDatabase((db) =>
      repairManagedRepository(db, repositoryPath()),
    );
    printJson({ status: "REPAIRED", health });
  });

program
  .command("doctor")
  .description("Diagnose revision parity, index health and operational state")
  .option("--format <format>", "json or human", "json")
  .option(
    "--vault-id <uuid>",
    "Limit operational residue diagnostics to one vault",
  )
  .option("--environment <name>", "Operational environment label", "default")
  .action(
    async (options: {
      format: string;
      vaultId?: string;
      environment: string;
    }) => {
      if (options.format !== "json" && options.format !== "human") {
        throw new Error("doctor --format must be json or human");
      }
      const report = await withDatabase((db) =>
        runDoctor(db, process.env, process.cwd(), {
          ...(options.vaultId ? { vaultId: options.vaultId } : {}),
          environment: options.environment,
        }),
      );
      if (options.format === "json") printJson(report);
      else console.log(renderDoctorReport(report));
      if (report.overall === "FAIL") process.exitCode = 1;
    },
  );

program.configureOutput({
  outputError: (message, write) => write(`ERROR: ${message}`),
});

try {
  await program.parseAsync(process.argv);
} catch (error) {
  // A guard or input refusal is an expected operator outcome, not a crash.
  if (
    !(error instanceof OperatorGuardError) &&
    !(error instanceof PasswordInputError)
  )
    throw error;
  console.error(`ERROR: ${error.message}`);
  process.exitCode = 1;
}
