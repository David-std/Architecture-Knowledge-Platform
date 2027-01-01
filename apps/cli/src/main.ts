import { config as loadEnvironment } from "dotenv";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Command, CommanderError } from "commander";
import {
  compareEvaluationRuns,
  summarizePacketBenchmark,
  type JsonRecord,
  type PacketObservation,
} from "./metrics.js";
import {
  AUDIT_EXPORT_CONFIRMATION,
  AuditExportClientError,
  RAW_EVIDENCE_EXPORT_CONFIRMATION,
  requestRawEvidenceExport,
  requestAuditExport,
} from "./audit-export.js";
import { AkpClient, changesNothing } from "./akp/client.js";
import { ACCOUNT_COMMANDS } from "./akp/commands/account.js";
import { CODE_COMMANDS } from "./akp/commands/code.js";
import { HISTORY_COMMANDS } from "./akp/commands/history.js";
import { CONNECT_COMMANDS } from "./akp/commands/connect.js";
import { KNOWLEDGE_COMMANDS } from "./akp/commands/knowledge.js";
import { RECOMMEND_COMMANDS } from "./akp/commands/recommend.js";
import { TEAM_COMMANDS } from "./akp/commands/team.js";
import { operationCommands } from "./akp/commands/operations.js";
import { toolCommands } from "./akp/commands/tools.js";
import { ConfigStore } from "./akp/config.js";
import { EXIT, usage } from "./akp/errors.js";
import { render, type Shape } from "./akp/output.js";
import {
  addGlobalOptions,
  addSharedOptions,
  DryRun,
  fail,
  processTerminal,
  register,
  sharedOptions,
  type CommandSpec,
  type GlobalOptions,
} from "./akp/spec.js";
import { positiveInteger, requestAkpApi } from "./api-client.js";
import { resolveCliVaultSelection } from "./vault-selection.js";
import { vaultRegistrationRequest } from "./vault-registration.js";

/** Set in the package people install, which has no .env of its own to read. */
declare const AKP_PACKAGED: boolean | undefined;
if (typeof AKP_PACKAGED === "undefined") loadEnvironment({ quiet: true });

/** The shared options of the command that is running. */
let running: { name: string; shared: GlobalOptions } = {
  name: "",
  shared: {},
};

/**
 * The commands from before 'akp auth login' call the API through here: with
 * AKP_API_TOKEN as always, or with the connection when there is no token.
 */
async function api<T = unknown>(
  route: string,
  init?: RequestInit,
  options: { idempotencyKey?: string | undefined } = {},
): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  if (running.shared.dryRun && !changesNothing(method, route))
    throw new DryRun({
      method,
      route,
      ...(typeof init?.body === "string"
        ? { body: JSON.parse(init.body) as unknown }
        : {}),
    });
  if (process.env.AKP_API_TOKEN)
    return requestAkpApi<T>({
      baseUrl: process.env.AKP_API_URL ?? "http://127.0.0.1:8080",
      token: process.env.AKP_API_TOKEN,
      route,
      init,
      ...(options.idempotencyKey
        ? { idempotencyKey: options.idempotencyKey }
        : {}),
    });
  const client = new AkpClient(storeFor(running.shared));
  // An agent lists the bases of its connection; the answer has the same shape.
  if (route === "/v1/vaults" && client.signedInAs === "AGENT")
    return {
      vaults: (await client.self()).bases.map((base) => ({
        id: base.id,
        space_id: base.spaceId,
        vault_key: base.key,
        name: base.name,
      })),
    } as T;
  return client.call<T>(route, {
    method: init?.method,
    ...(typeof init?.body === "string"
      ? { body: JSON.parse(init.body) as unknown }
      : {}),
    idempotencyKey: options.idempotencyKey,
  });
}

const storeFor = (shared: GlobalOptions) =>
  new ConfigStore(undefined, {
    ...process.env,
    ...(shared.configuration
      ? { AKP_CONFIGURATION: shared.configuration }
      : {}),
  });

/** What the older commands show to a person; programs still get JSON. */
const SHAPES: Readonly<Record<string, Shape>> = {
  search: {
    rows: "hits",
    columns: [
      { field: "title", title: "title" },
      { field: "document.path", title: "path" },
      { field: "trust", title: "trust" },
      { field: "documentId", title: "document" },
    ],
  },
  vaults: {
    rows: "vaults",
    columns: [
      { field: "name", title: "name" },
      { field: "vault_key", title: "key" },
      { field: "id", title: "id" },
    ],
  },
  reviews: {
    rows: "reviews",
    columns: [
      { field: "id", title: "id" },
      { field: "status", title: "status" },
      { field: "impact_manifest.summary", title: "summary" },
      { field: "updated_at", title: "updated" },
    ],
  },
};

function printJson(value: unknown): void {
  const terminal = processTerminal();
  const shape = SHAPES[running.name];
  const format =
    running.shared.format ?? (shape && terminal.interactive ? "table" : "json");
  // Their own --limit already went to the server.
  const { limit: _limit, ...shared } = running.shared;
  terminal.out(render(value, shape ?? {}, { ...shared, format }, terminal));
}

async function runEvaluationTarget(options: {
  spaceId: string;
  vaultId: string;
  evalPack: string;
  idempotencyKey?: string;
}): Promise<void> {
  const { idempotencyKey, ...payload } = options;
  printJson(
    await api(
      "/v1/evals/run",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      { idempotencyKey },
    ),
  );
}

interface AuditCommandOptions {
  vaultId: string;
  confirm: string;
  output?: string;
  locator?: string;
  maxPackets?: number;
}

async function runAuditExportCommand(
  options: AuditCommandOptions,
): Promise<void> {
  try {
    printJson(
      await requestAuditExport({
        apiBase: serverAddress(),
        token: personToken(),
        vaultId: options.vaultId,
        confirmation: options.confirm,
        ...(options.output ? { outputPath: options.output } : {}),
        ...(options.locator ? { locator: options.locator } : {}),
        ...(options.maxPackets ? { maxPackets: options.maxPackets } : {}),
      }),
    );
  } catch (error) {
    if (error instanceof AuditExportClientError) {
      printJson({
        status: "FAILED",
        error: {
          code: error.code,
          status: error.status,
          details: error.details,
        },
      });
      process.exitCode = 1;
      return;
    }
    throw error;
  }
}

interface RawEvidenceCommandOptions {
  vaultId: string;
  evidenceId?: string;
  locator?: string;
  confirm: string;
  output?: string;
  maxBytes?: number;
}

async function runRawEvidenceExportCommand(
  options: RawEvidenceCommandOptions,
): Promise<void> {
  try {
    printJson(
      await requestRawEvidenceExport({
        apiBase: serverAddress(),
        token: personToken(),
        vaultId: options.vaultId,
        ...(options.evidenceId ? { evidenceId: options.evidenceId } : {}),
        ...(options.locator ? { locator: options.locator } : {}),
        confirmation: options.confirm,
        ...(options.output ? { outputPath: options.output } : {}),
        ...(options.maxBytes ? { maxBytes: options.maxBytes } : {}),
      }),
    );
  } catch (error) {
    if (error instanceof AuditExportClientError) {
      printJson({
        status: "FAILED",
        error: {
          code: error.code,
          status: error.status,
          details: error.details,
        },
      });
      process.exitCode = 1;
      return;
    }
    throw error;
  }
}

const interactive = processTerminal().interactive;
const program = new Command()
  .name("akp")
  .description(
    "Architecture Knowledge Platform: ask, add sources, propose and decide with your team",
  )
  .version("0.2.0")
  // A command written wrongly ends with its own exit code, and as JSON when
  // a program is reading: both are handled where the command line is parsed.
  .exitOverride()
  .configureOutput({
    outputError: (message, write) => {
      if (interactive) write(message);
    },
  })
  .addHelpText(
    "after",
    [
      "",
      "Start with 'akp auth login --server <address>'. Then 'akp base list', 'akp ask', 'akp source add'.",
      "Programs: 'akp commands --format json' lists everything with its options and exit codes.",
      "AKP_API_URL and AKP_API_TOKEN, when set, are used instead of the login.",
      "Work on the server itself (migrations, vault import, doctor) uses 'akp-operator'.",
    ].join("\n"),
  );
addGlobalOptions(program);
program.hook("preAction", (_program, command) => {
  running = {
    name: command.name(),
    shared: sharedOptions(program, command),
  };
});

/** The person's own token, for the exports, which an agent cannot ask for. */
const personToken = () =>
  process.env.AKP_API_TOKEN ??
  storeFor(running.shared).credential()?.token ??
  "";
const serverAddress = () => new AkpClient(storeFor(running.shared)).server;

const auditExport = program
  .command("audit")
  .description("Sanitized external-review export commands");
auditExport
  .command("export")
  .description(
    "Export a sanitized audit ZIP; without --output, print only its metadata",
  )
  .requiredOption("--vault-id <uuid>", "Authorized vault UUID")
  .requiredOption(
    "--confirm <literal>",
    `Required literal: ${AUDIT_EXPORT_CONFIRMATION}`,
  )
  .option(
    "--max-packets <count>",
    "Maximum redacted packet manifests",
    positiveInteger,
  )
  .option(
    "--locator <json>",
    "Evidence locator filter JSON (object or array); omit for all evidence",
  )
  .option("--output <path>", "Explicit ZIP destination inside AKP_EXPORT_ROOTS")
  .action(runAuditExportCommand);

const evidenceExport = program
  .command("evidence")
  .description("Raw evidence export (disabled unless the node enables it)");
const rawEvidenceExport = evidenceExport
  .command("export-raw")
  .description("Export one explicitly selected raw evidence object");
rawEvidenceExport
  .requiredOption("--vault-id <uuid>", "Authorized vault UUID")
  .option("--evidence-id <uuid>", "Evidence UUID selector")
  .option("--locator <json>", "Evidence locator selector JSON")
  .requiredOption(
    "--confirm <literal>",
    `Required literal: ${RAW_EVIDENCE_EXPORT_CONFIRMATION}`,
  )
  .option("--max-bytes <count>", "Maximum raw bytes", positiveInteger)
  .option(
    "--output <path>",
    "Explicit binary destination inside AKP_EXPORT_ROOTS",
  )
  .action(async (options: RawEvidenceCommandOptions) => {
    if (!options.evidenceId && !options.locator) {
      throw new Error("Provide --evidence-id or --locator.");
    }
    await runRawEvidenceExportCommand(options);
  });

const profile = program
  .command("profile")
  .description("Versioned KnowledgeProfile governance");

profile
  .command("list")
  .description("Profiles of a vault")
  .requiredOption("--space-id <uuid>", "Owning space UUID")
  .requiredOption("--vault-id <uuid>", "Bound vault UUID")
  .action(async (options: { spaceId: string; vaultId: string }) => {
    const params = new URLSearchParams({
      spaceId: options.spaceId,
      vaultId: options.vaultId,
    });
    printJson(await api(`/v1/schema/profiles?${params.toString()}`));
  });

profile
  .command("get")
  .description("One revision of a profile")
  .requiredOption("--space-id <uuid>", "Owning space UUID")
  .requiredOption("--vault-id <uuid>", "Bound vault UUID")
  .requiredOption("--revision-id <uuid>", "KnowledgeProfile revision UUID")
  .action(
    async (options: {
      spaceId: string;
      vaultId: string;
      revisionId: string;
    }) => {
      const params = new URLSearchParams({
        spaceId: options.spaceId,
        vaultId: options.vaultId,
      });
      printJson(
        await api(
          `/v1/schema/profiles/${options.revisionId}?${params.toString()}`,
        ),
      );
    },
  );

profile
  .command("validate")
  .description("Check a profile file")
  .requiredOption("--space-id <uuid>", "Owning space UUID")
  .requiredOption("--vault-id <uuid>", "Bound vault UUID")
  .requiredOption("--file <path>", "KnowledgeProfile JSON file")
  .action(
    async (options: { spaceId: string; vaultId: string; file: string }) => {
      const profileValue = JSON.parse(
        readFileSync(path.resolve(options.file), "utf8"),
      ) as unknown;
      printJson(
        await api("/v1/schema/profiles/validate", {
          method: "POST",
          body: JSON.stringify({
            spaceId: options.spaceId,
            vaultId: options.vaultId,
            profile: profileValue,
          }),
        }),
      );
    },
  );

profile
  .command("diff")
  .description("What changes between two profiles")
  .requiredOption("--space-id <uuid>", "Owning space UUID")
  .requiredOption("--vault-id <uuid>", "Bound vault UUID")
  .requiredOption("--file <path>", "Candidate KnowledgeProfile JSON file")
  .option("--base-revision-id <uuid>", "Optional durable base revision")
  .action(
    async (options: {
      spaceId: string;
      vaultId: string;
      file: string;
      baseRevisionId?: string;
    }) => {
      const candidateProfile = JSON.parse(
        readFileSync(path.resolve(options.file), "utf8"),
      ) as unknown;
      printJson(
        await api("/v1/schema/profiles/diff", {
          method: "POST",
          body: JSON.stringify({
            spaceId: options.spaceId,
            vaultId: options.vaultId,
            candidateProfile,
            ...(options.baseRevisionId
              ? { baseRevisionId: options.baseRevisionId }
              : {}),
          }),
        }),
      );
    },
  );

/**
 * Dry-runs a candidate KnowledgeProfile file against a vault's corpus. Both
 * `akp profile dry-run` and `akp schema dry-run` run it.
 */
function profileDryRunCommand(command: Command): Command {
  return command
    .requiredOption("--space-id <uuid>", "Owning space UUID")
    .requiredOption("--vault-id <uuid>", "Bound vault UUID")
    .requiredOption("--file <path>", "Candidate KnowledgeProfile JSON file")
    .option("--supersedes-revision-id <uuid>", "Revision explicitly superseded")
    .action(
      async (options: {
        spaceId: string;
        vaultId: string;
        file: string;
        supersedesRevisionId?: string;
      }) => {
        const profileValue = JSON.parse(
          readFileSync(path.resolve(options.file), "utf8"),
        ) as unknown;
        printJson(
          await api("/v1/schema/dry-run", {
            method: "POST",
            body: JSON.stringify({
              spaceId: options.spaceId,
              vaultId: options.vaultId,
              profile: profileValue,
              ...(options.supersedesRevisionId
                ? { supersedesRevisionId: options.supersedesRevisionId }
                : {}),
            }),
          }),
        );
      },
    );
}

profileDryRunCommand(
  profile.command("dry-run").description("Try a profile without applying it"),
);

profile
  .command("activate")
  .description("Activate a profile that was tried")
  .requiredOption("--space-id <uuid>", "Owning space UUID")
  .requiredOption("--vault-id <uuid>", "Bound vault UUID")
  .requiredOption("--revision-id <uuid>", "KnowledgeProfile revision UUID")
  .requiredOption("--dry-run-id <uuid>", "Pinned dry-run UUID")
  .requiredOption(
    "--profile-hash <sha256>",
    "Expected canonical profile SHA-256",
  )
  .requiredOption("--corpus-revision <revision>", "Expected corpus revision")
  .action(
    async (options: {
      spaceId: string;
      vaultId: string;
      revisionId: string;
      dryRunId: string;
      profileHash: string;
      corpusRevision: string;
    }) => {
      printJson(
        await api("/v1/schema/activate", {
          method: "POST",
          body: JSON.stringify({
            spaceId: options.spaceId,
            vaultId: options.vaultId,
            profileRevisionId: options.revisionId,
            dryRunId: options.dryRunId,
            expectedProfileHash: options.profileHash,
            expectedCorpusRevision: options.corpusRevision,
          }),
        }),
      );
    },
  );

const vault = program
  .command("vault")
  .description("Vault registry operations through the authenticated API");

vault
  .command("register")
  .description("Register a vault through POST /v1/vaults (admin)")
  .requiredOption("--vault-key <key>", "Stable registry key")
  .requiredOption("--name <name>", "Human-readable vault name")
  .requiredOption("--space-id <uuid>", "Owning space UUID")
  .requiredOption(
    "--local-path <path>",
    "Canonical vault path as seen by the AKP API node",
  )
  .option("--git-repository <uri>", "Git repository URI")
  .option("--visibility <visibility>", "PRIVATE, TEAM or CENTRAL", "PRIVATE")
  .option("--default-branch <branch>", "Default branch", "main")
  .option("--content-root <paths...>", "Content roots", ["."])
  .option("--source-root <paths...>", "Source roots", [])
  .option("--eval-pack <name>", "Evaluation pack", "generic")
  .option(
    "--idempotency-key <key>",
    "Stable retry key; reuse it after a lost/uncertain response",
  )
  .action(
    async (options: {
      vaultKey: string;
      name: string;
      spaceId: string;
      localPath: string;
      gitRepository?: string;
      visibility: "PRIVATE" | "TEAM" | "CENTRAL";
      defaultBranch: string;
      contentRoot: string[];
      sourceRoot: string[];
      evalPack: string;
      idempotencyKey?: string;
    }) => {
      printJson(
        await api(
          "/v1/vaults",
          {
            method: "POST",
            body: JSON.stringify(vaultRegistrationRequest(options)),
          },
          { idempotencyKey: options.idempotencyKey },
        ),
      );
    },
  );

program
  .command("status")
  .description("Capabilities, corpus and queues of the server")
  .action(async () => {
    printJson(await api("/v1/status"));
  });

program
  .command("vaults")
  .description("List vaults visible to the authenticated API credential")
  .action(async () => {
    printJson(await api("/v1/vaults"));
  });

/** `--base` takes a name, a key or an id, as in the rest of commands. */
const isBaseId = (base: string | undefined) =>
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(base ?? "");
const baseIds = (options: { vaultId?: string[]; base?: string }) =>
  isBaseId(options.base)
    ? [...(options.vaultId ?? []), options.base!]
    : options.vaultId;
const baseSelectors = (options: {
  vaultId?: string[];
  vault?: string[];
  base?: string;
}) => {
  if (options.base && !isBaseId(options.base))
    return [...(options.vault ?? []), options.base];
  if (options.base || options.vault?.length || options.vaultId?.length)
    return options.vault;
  // None was said: the usual one, as the rest of the commands do.
  const usual =
    process.env.AKP_BASE?.trim() ||
    storeFor(program.opts<GlobalOptions>()).current().base;
  return usual ? [usual] : undefined;
};

program
  .command("search")
  .description("Find passages of the approved knowledge")
  .argument("<query>")
  .option("--space-id <uuid>", "Authorized space UUID; optional with --vault")
  .option("--vault-id <uuid...>", "Target vault UUID(s), retained for scripts")
  .option("--vault <name-or-key...>", "Target authorized vault name/key(s)")
  .option("--base <name-or-id>", "The same, as the other commands say it")
  .option("--federated", "Explicitly allow multiple-vault synthesis", false)
  .option("--limit <number>", "Maximum hits", positiveInteger, 10)
  .option("--mode <mode>", "Retrieval mode", "SOURCE_BACKED")
  .option(
    "--brief",
    "Per hit only identity, title, section, trust, screening and excerpt",
    false,
  )
  .option(
    "--as-of <time-or-commit>",
    "Read the approved knowledge as it stood at an ISO 8601 time or managed commit",
  )
  .action(
    async (
      query: string,
      options: {
        spaceId?: string;
        vaultId?: string[];
        vault?: string[];
        base?: string;
        federated: boolean;
        limit: number;
        mode: string;
        brief: boolean;
        asOf?: string;
      },
    ) => {
      const scope = await resolveCliVaultSelection({
        spaceId: options.spaceId,
        vaultIds: baseIds(options),
        vaultSelectors: baseSelectors(options),
        listVisibleVaults: async () => {
          const response = await api<{ vaults?: unknown[] }>("/v1/vaults");
          return response.vaults ?? [];
        },
      });
      printJson(
        await api("/v1/search", {
          method: "POST",
          body: JSON.stringify({
            query,
            spaceId: scope.spaceId,
            vaultIds: scope.vaultIds,
            ...(scope.vaultIds.length === 1
              ? { vaultId: scope.vaultIds[0] }
              : {}),
            federated: options.federated,
            limit: options.limit,
            mode: options.mode,
            ...(options.brief ? { view: "BRIEF" } : {}),
            ...(options.asOf ? { asOf: options.asOf } : {}),
          }),
        }),
      );
    },
  );

program
  .command("context")
  .description("Build a context packet for a model")
  .argument("<query>")
  .option("--space-id <uuid>", "Authorized space UUID; optional with --vault")
  .option("--vault-id <uuid...>", "Target vault UUID(s), retained for scripts")
  .option("--vault <name-or-key...>", "Target authorized vault name/key(s)")
  .option("--base <name-or-id>", "The same, as the other commands say it")
  .option("--federated", "Explicitly allow multiple-vault synthesis", false)
  .option("--intent <intent>", "Retrieval intent", "CONCEPTUAL")
  .option("--max-tokens <number>", "Context budget", positiveInteger, 6000)
  .option(
    "--as-of <time-or-commit>",
    "Read the approved knowledge as it stood at an ISO 8601 time or managed commit",
  )
  .action(
    async (
      query: string,
      options: {
        spaceId?: string;
        vaultId?: string[];
        vault?: string[];
        base?: string;
        federated: boolean;
        intent: string;
        maxTokens: number;
        asOf?: string;
      },
    ) => {
      const scope = await resolveCliVaultSelection({
        spaceId: options.spaceId,
        vaultIds: baseIds(options),
        vaultSelectors: baseSelectors(options),
        listVisibleVaults: async () => {
          const response = await api<{ vaults?: unknown[] }>("/v1/vaults");
          return response.vaults ?? [];
        },
      });
      printJson(
        await api("/v1/context", {
          method: "POST",
          body: JSON.stringify({
            query,
            spaceId: scope.spaceId,
            vaultIds: scope.vaultIds,
            ...(scope.vaultIds.length === 1
              ? { vaultId: scope.vaultIds[0] }
              : {}),
            federated: options.federated,
            intent: options.intent,
            maxTokens: options.maxTokens,
            ...(options.asOf ? { asOf: options.asOf } : {}),
          }),
        }),
      );
    },
  );

program
  .command("ingest")
  .description(
    "Add a file that is already on the server; from this computer use 'akp source add'",
  )
  .argument(
    "<server-path>",
    "Path visible to the AKP API/worker and allowed by AKP_INGEST_ROOTS",
  )
  .requiredOption("--space-id <uuid>", "Authorized space UUID")
  .requiredOption("--vault-id <uuid>", "Target vault UUID")
  .option("--title <title>")
  .option("--media-type <mediaType>")
  .option(
    "--idempotency-key <key>",
    "Stable retry key; reuse it after a lost/uncertain response",
  )
  .action(
    async (
      serverPath: string,
      options: {
        spaceId: string;
        vaultId: string;
        title?: string;
        mediaType?: string;
        idempotencyKey?: string;
      },
    ) => {
      printJson(
        await api(
          "/v1/ingest",
          {
            method: "POST",
            body: JSON.stringify({
              spaceId: options.spaceId,
              vaultId: options.vaultId,
              sourceUri: serverPath,
              policy: "REVIEW_REQUIRED",
              ...(options.title ? { title: options.title } : {}),
              ...(options.mediaType ? { mediaType: options.mediaType } : {}),
            }),
          },
          { idempotencyKey: options.idempotencyKey },
        ),
      );
    },
  );

program
  .command("reviews")
  .description("Every review you can see")
  .action(async () => {
    printJson(await api("/v1/reviews"));
  });

program
  .command("review")
  .description("Decide a review, or work with them: list, show, approve…")
  .argument("<id>")
  .option("--decision <decision>", "APPROVE, REJECT or REQUEST_CHANGES")
  .option("--reason <reason>", "Human decision rationale")
  .option(
    "--idempotency-key <key>",
    "Stable retry key; reuse it after a lost/uncertain response",
  )
  .action(
    async (
      id: string,
      options: {
        decision?: string;
        reason?: string;
        idempotencyKey?: string;
      },
    ) => {
      if (!options.decision || !options.reason)
        throw usage(
          "A decision needs --decision and --reason.",
          "Or use 'akp review approve <id> --reason <text>'.",
        );
      printJson(
        await api(
          `/v1/reviews/${id}/decision`,
          {
            method: "POST",
            body: JSON.stringify({
              decision: options.decision,
              reason: options.reason,
            }),
          },
          { idempotencyKey: options.idempotencyKey },
        ),
      );
    },
  );

const evaluation = program
  .command("eval")
  .description("Run and compare persisted evaluation results");

evaluation
  .command("run")
  .description("Run the checked-in critical evaluation suite")
  .requiredOption("--space-id <uuid>", "Authorized space UUID")
  .requiredOption("--vault-id <uuid>", "Target vault UUID")
  .option(
    "--eval-pack <name>",
    "Generic or registered vault eval pack",
    "generic",
  )
  .option(
    "--idempotency-key <key>",
    "Stable retry key; reuse it after a lost/uncertain response",
  )
  .action(runEvaluationTarget);

evaluation
  .command("compare")
  .description(
    "Compare two persisted evaluation runs (candidate minus baseline)",
  )
  .option("--baseline <run-id>", "Baseline eval run ID")
  .option("--candidate <run-id>", "Candidate eval run ID")
  .action(async (options: { baseline?: string; candidate?: string }) => {
    const baselineId = options.baseline;
    const candidateId = options.candidate;
    if (Boolean(baselineId) !== Boolean(candidateId)) {
      throw new Error("Provide both --baseline and --candidate, or omit both.");
    }

    const response = await api<{ runs?: JsonRecord[] }>("/v1/evals");
    const runs = response.runs ?? [];
    let baseline: JsonRecord | undefined;
    let candidate: JsonRecord | undefined;

    if (baselineId && candidateId) {
      baseline = runs.find(
        (run) => String(run.id ?? run.runId ?? "") === baselineId,
      );
      candidate = runs.find(
        (run) => String(run.id ?? run.runId ?? "") === candidateId,
      );
      if (!baseline)
        throw new Error(`Baseline eval run not found: ${baselineId}`);
      if (!candidate)
        throw new Error(`Candidate eval run not found: ${candidateId}`);
    } else {
      [candidate, baseline] = runs;
      if (!baseline || !candidate) {
        throw new Error(
          "At least two persisted eval runs are required for comparison.",
        );
      }
    }

    printJson(compareEvaluationRuns(baseline, candidate));
  });

const benchmark = program
  .command("benchmark")
  .description("Run measured platform benchmarks");

benchmark
  .command("retrieval")
  .description("Execute the server retrieval configuration comparison matrix")
  .requiredOption("--space-id <uuid>", "Authorized space UUID")
  .requiredOption("--vault-id <uuid>", "Target vault UUID")
  .option(
    "--eval-pack <name>",
    "Generic or registered vault eval pack",
    "generic",
  )
  .action(
    async (options: { spaceId: string; vaultId: string; evalPack: string }) => {
      printJson(
        await api("/v1/evals/benchmark", {
          method: "POST",
          body: JSON.stringify(options),
        }),
      );
    },
  );

benchmark
  .command("packet")
  .description("Measure real context-packet generation for one query")
  .argument("<query>", "Query used to build each context packet")
  .option(
    "--runs <count>",
    "Number of observed packet builds",
    positiveInteger,
    3,
  )
  .option("--max-tokens <count>", "Packet token budget", positiveInteger, 6000)
  .option(
    "--limit <count>",
    "Maximum retrieval hits per packet",
    positiveInteger,
    20,
  )
  .option("--intent <intent>", "Packet intent", "CONCEPTUAL")
  .option("--mode <mode>", "Retrieval mode", "SOURCE_BACKED")
  .requiredOption("--space-id <uuid>", "Authorized space UUID")
  .requiredOption("--vault-id <uuid...>", "Target vault UUID(s)")
  .option("--federated", "Explicitly allow multiple-vault synthesis", false)
  .action(
    async (
      query: string,
      options: {
        runs: number;
        maxTokens: number;
        limit: number;
        intent: string;
        mode: string;
        spaceId: string;
        vaultId: string[];
        federated: boolean;
      },
    ) => {
      const observations: PacketObservation[] = [];
      for (let index = 0; index < options.runs; index += 1) {
        const started = performance.now();
        const packet = await api<JsonRecord>("/v1/context", {
          method: "POST",
          body: JSON.stringify({
            query,
            maxTokens: options.maxTokens,
            limit: options.limit,
            intent: options.intent,
            mode: options.mode,
            spaceId: options.spaceId,
            vaultIds: baseIds(options),
            ...(options.vaultId.length === 1
              ? { vaultId: options.vaultId[0] }
              : {}),
            federated: options.federated,
          }),
        });
        observations.push({ latencyMs: performance.now() - started, packet });
      }
      printJson(summarizePacketBenchmark(query, observations));
    },
  );

const schema = program
  .command("schema")
  .description("Knowledge-schema governance commands");

profileDryRunCommand(
  schema
    .command("dry-run")
    .description(
      "Dry-run a candidate KnowledgeProfile file against the vault corpus",
    ),
);

const lint = program
  .command("lint")
  .description("Deterministic knowledge lint commands");

lint
  .command("run")
  .description("Check the documents for structural problems")
  .option("--trigger <trigger>", "MANUAL or SCHEDULED", "MANUAL")
  .option(
    "--idempotency-key <key>",
    "Stable retry key; reuse it after a lost/uncertain response",
  )
  .action(async (options: { trigger: string; idempotencyKey?: string }) => {
    printJson(
      await api(
        "/v1/lint/run",
        {
          method: "POST",
          body: JSON.stringify({ trigger: options.trigger.toUpperCase() }),
        },
        { idempotencyKey: options.idempotencyKey },
      ),
    );
  });

/** The commands from before take the shared options too. */
const shareWith = (command: Command): void => {
  if (!command.commands.length) addSharedOptions(command);
  for (const child of command.commands) shareWith(child);
};
for (const command of program.commands) shareWith(command);

const commands: CommandSpec[] = [
  ...ACCOUNT_COMMANDS,
  ...CODE_COMMANDS,
  ...HISTORY_COMMANDS,
  ...CONNECT_COMMANDS,
  ...KNOWLEDGE_COMMANDS,
  ...TEAM_COMMANDS,
  ...RECOMMEND_COMMANDS,
];
commands.push(...toolCommands(program, () => commands));
/** The commands there are already, those from before included. */
const taken = new Set(commands.map(({ path }) => path.join(" ")));
const note = (command: Command, path: readonly string[]): void => {
  if (
    path.length &&
    command.registeredArguments.length + command.options.length
  )
    taken.add(path.join(" "));
  if (path.length && !command.commands.length) taken.add(path.join(" "));
  for (const child of command.commands) note(child, [...path, child.name()]);
};
note(program, []);
commands.push(...operationCommands(taken));
register(
  program,
  [
    { name: "auth", summary: "Sign in and out, and see who you are" },
    { name: "config", summary: "Server, usual base and other settings" },
    { name: "base", summary: "Knowledge bases and how they answer" },
    { name: "source", summary: "Add files and follow their processing" },
    { name: "doc", summary: "Approved documents" },
    { name: "proposal", summary: "Propose knowledge" },
    { name: "review", summary: "Decide proposals" },
    { name: "check", summary: "Quality checks of a base" },
    { name: "org", summary: "Organizations" },
    { name: "space", summary: "Spaces of an organization" },
    { name: "person", summary: "People, their roles and invitations" },
    { name: "agent", summary: "Applications and agents that act for you" },
    { name: "session", summary: "Work sessions shared by people and agents" },
    { name: "decision", summary: "Decisions of a session" },
    { name: "ticket", summary: "Jira, Linear and GitHub in a session" },
    { name: "policy", summary: "What agents may do without a person" },
    { name: "model", summary: "The model of each task" },
    { name: "tool", summary: "Jira, Linear and GitHub connected to a base" },
    { name: "connector", summary: "Connectors that send signed changes" },
    { name: "graph", summary: "How documents and concepts relate" },
    { name: "code", summary: "The map of your repositories, in short answers" },
    { name: "project", summary: "Repositories whose code is known" },
    { name: "fact", summary: "Facts and when they were true" },
    { name: "conflict", summary: "Documents that contradict each other" },
    { name: "error", summary: "Known failures and what was learnt" },
    { name: "context-packet", summary: "Context packets made before" },
    { name: "peer", summary: "Other AKP servers" },
  ],
  commands,
);

const HELP_GROUPS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["Start:", ["auth", "connect", "config", "base", "home"]],
  [
    "Use knowledge:",
    [
      "ask",
      "search",
      "doc",
      "context",
      "context-packet",
      "graph",
      "fact",
      "code",
    ],
  ],
  [
    "Add and review:",
    ["source", "project", "proposal", "review", "check", "conflict", "error"],
  ],
  ["Work together:", ["session", "decision", "ticket"]],
  [
    "Run a team:",
    [
      "org",
      "space",
      "person",
      "agent",
      "policy",
      "audit",
      "model",
      "tool",
      "connector",
    ],
  ],
  ["For programs:", ["api", "commands", "completion", "mcp"]],
];
const placeInHelp = (name: string) => {
  const place = HELP_GROUPS.findIndex(([, names]) => names.includes(name));
  return place < 0 ? HELP_GROUPS.length : place;
};
(program.commands as Command[]).sort(
  (left, right) => placeInHelp(left.name()) - placeInHelp(right.name()),
);
for (const command of program.commands)
  command.helpGroup(
    HELP_GROUPS.find(([, names]) => names.includes(command.name()))?.[0] ??
      "Server and evaluation:",
  );

try {
  await program.parseAsync(process.argv);
} catch (error) {
  if (error instanceof CommanderError) {
    // Help and version end well; the rest was already said to a person.
    if (error.exitCode === 0) process.exitCode = 0;
    else if (interactive) process.exitCode = EXIT.USAGE;
    else
      fail(
        usage(
          error.message.replace(/^error: /u, ""),
          process.platform === "win32" &&
            error.code === "commander.excessArguments"
            ? 'In PowerShell, a list with commas goes between quotes: --fields "id,title". Add --help to see how it is written.'
            : "Add --help to see how it is written.",
        ),
        running.shared,
        processTerminal(),
      );
  } else if (error instanceof DryRun)
    printJson({ dryRun: true, ...error.request });
  else fail(error, running.shared, processTerminal());
}
