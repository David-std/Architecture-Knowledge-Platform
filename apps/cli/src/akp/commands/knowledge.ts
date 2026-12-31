import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { opendir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { CliError, EXIT, usage } from "../errors.js";
import {
  change,
  option,
  several,
  text,
  within,
  type CommandSpec,
  type Context,
} from "../spec.js";

/** What the server reads; other files are left out when a folder is added. */
const READABLE = new Set(
  "pdf docx pptx xlsx epub png jpg jpeg webp tif tiff mp3 wav md markdown txt csv html htm".split(
    " ",
  ),
);
const SKIPPED_FOLDERS = new Set(["node_modules", "__pycache__"]);
/** No server takes more; each one may take less, and says so. */
const MAX_BYTES = 512 * 1024 * 1024;
const FINISHED = new Set([
  "REVIEW_REQUIRED",
  "AUTO_APPROVED",
  "MERGED",
  "INDEXED",
  "EVALUATED",
  "COMPLETED",
  "NO_MATERIAL",
  "CANCELLED",
  "FAILED",
  "QUARANTINED",
]);
const UNSUCCESSFUL = new Set(["CANCELLED", "FAILED", "QUARANTINED"]);

export const isReadable = (file: string) =>
  READABLE.has(path.extname(file).slice(1).toLowerCase());

/** The files of the paths given, folders included, without following links. */
export async function filesIn(
  paths: readonly string[],
): Promise<{ files: string[]; leftOut: string[] }> {
  const files: string[] = [];
  const leftOut: string[] = [];
  const visit = async (target: string, named: boolean): Promise<void> => {
    const entry = await stat(target).catch(() => null);
    if (!entry)
      throw new CliError({
        code: "FILE_NOT_FOUND",
        message: `There is nothing at ${target}.`,
        exitCode: EXIT.NOT_FOUND,
      });
    if (entry.isDirectory()) {
      const names: string[] = [];
      for await (const child of await opendir(target)) {
        if (child.name.startsWith(".") || child.isSymbolicLink()) continue;
        if (child.isDirectory() && SKIPPED_FOLDERS.has(child.name)) continue;
        names.push(child.name);
      }
      for (const name of names.sort())
        await visit(path.join(target, name), false);
      return;
    }
    if (named || isReadable(target)) files.push(target);
    else leftOut.push(target);
  };
  for (const target of paths) await visit(path.resolve(target), true);
  return { files: [...new Set(files)], leftOut };
}

/** Text from an option, a file with @path, or what is piped with "-". */
export function content(value: string): string {
  if (value === "-") return readFileSync(0, "utf8");
  if (value.startsWith("@")) return readFileSync(value.slice(1), "utf8");
  return value;
}

interface Job {
  id: string;
  state: string;
  error?: unknown;
  stage_outputs?: { reviewId?: string };
}

async function finished(
  context: Context,
  baseId: string,
  jobIds: readonly string[],
  minutes: number,
): Promise<Map<string, Job>> {
  const until = Date.now() + minutes * 60_000;
  const done = new Map<string, Job>();
  while (done.size < jobIds.length) {
    for (const id of jobIds) {
      if (done.has(id)) continue;
      const job = await context.client.call<Job>(`/v1/ingest/${id}`, {
        baseId,
      });
      if (FINISHED.has(job.state)) {
        done.set(id, job);
        context.say(`${done.size}/${jobIds.length} processed`);
      }
    }
    if (done.size < jobIds.length) {
      if (Date.now() > until)
        throw new CliError({
          code: "STILL_PROCESSING",
          message: `${jobIds.length - done.size} of ${jobIds.length} are still being processed.`,
          hint: "They go on in the server: see 'akp source jobs'.",
          exitCode: EXIT.TIMED_OUT,
        });
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
  return done;
}

async function addSources(context: Context): Promise<unknown> {
  const base = await context.client.base(context.global.base);
  const { files, leftOut } = await filesIn(context.args[0] as string[]);
  if (leftOut.length)
    context.say(
      `${leftOut.length} files are of a type AKP does not read and are left out.`,
    );
  if (!files.length)
    throw usage(
      "There is no file to add.",
      "Accepted: PDF, Word, PowerPoint, Excel, images, audio, Markdown, text, CSV and HTML. A ZIP has to be unpacked first.",
    );
  if (context.global.dryRun)
    return {
      base: base.name,
      added: 0,
      failed: 0,
      leftOut: leftOut.length,
      sources: files.map((file) => ({
        file: shown(file),
        state: "WOULD_ADD",
        jobId: null,
        detail: null,
      })),
    };
  const results: Array<{
    file: string;
    state: string;
    jobId: string | null;
    reviewId?: string | null;
    detail: string | null;
  }> = new Array(files.length);
  let next = 0;
  let sent = 0;
  const title = option(context, "title");
  const sentAs = new Map<string, string>();
  const send = async () => {
    while (next < files.length) {
      const index = next;
      next += 1;
      const file = files[index]!;
      try {
        const { size } = await stat(file);
        if (size > MAX_BYTES)
          throw usage(`It is larger than ${MAX_BYTES / 1024 / 1024} MB.`);
        const bytes = new Uint8Array(await readFile(file));
        const query = new URLSearchParams({
          spaceId: base.spaceId,
          vaultId: base.id,
          fileName: path.basename(file),
          ...(title && files.length === 1 ? { title } : {}),
          ...(context.options.localOnly
            ? { modelResidency: "LOCAL_ONLY" }
            : {}),
          // The server knows the content of each file of the base.
          ...(context.options.again ? {} : { skipExisting: "true" }),
        });
        const sha = createHash("sha256").update(bytes).digest("hex");
        const twin = sentAs.get(sha);
        if (twin && !context.options.again) {
          results[index] = {
            file: shown(file),
            state: "SAME_CONTENT",
            jobId: null,
            detail: `The same as ${shown(twin)}.`,
          };
          sent += 1;
          continue;
        }
        sentAs.set(sha, file);
        const job = (await (
          await context.client.send(`/v1/ingest/upload?${query}`, {
            method: "POST",
            bytes,
            baseId: base.id,
          })
        ).json()) as { jobId: string; state: string; alreadyAdded?: boolean };
        results[index] = {
          file: shown(file),
          state: job.state,
          jobId: job.jobId,
          detail: job.alreadyAdded ? "It was already in the base." : null,
        };
      } catch (error) {
        // Without a session or a server the rest would fail the same way.
        if (
          error instanceof CliError &&
          (error.exitCode === EXIT.NOT_SIGNED_IN ||
            error.exitCode === EXIT.UNAVAILABLE)
        )
          throw error;
        results[index] = {
          file: shown(file),
          state: "NOT_ADDED",
          jobId: null,
          detail: error instanceof Error ? error.message : String(error),
        };
      }
      sent += 1;
      context.say(`${sent}/${files.length} ${path.basename(file)}`);
    }
  };
  await Promise.all([send(), send(), send()]);
  if (context.options.wait) {
    const jobs = await finished(
      context,
      base.id,
      results.flatMap(({ jobId }) => (jobId ? [jobId] : [])),
      Number(context.options.timeout ?? 30),
    );
    for (const result of results) {
      const job = result.jobId ? jobs.get(result.jobId) : undefined;
      if (!job) continue;
      result.state = job.state;
      result.reviewId = job.stage_outputs?.reviewId ?? null;
    }
  }
  const failed = results.filter(
    ({ state }) => state === "NOT_ADDED" || UNSUCCESSFUL.has(state),
  ).length;
  const added = results.filter(
    ({ jobId, state, detail }) => jobId && !UNSUCCESSFUL.has(state) && !detail,
  ).length;
  if (failed) process.exitCode = EXIT.FAILED;
  return {
    base: base.name,
    added,
    alreadyThere: results.length - failed - added,
    failed,
    leftOut: leftOut.length,
    sources: results,
  };
}

interface Citation {
  path?: string;
  trust?: string;
  sourceLocation?: { page?: number };
}

interface Answer {
  status: string;
  message?: string;
  reason?: string;
  answer: string | null;
  claims?: Array<{ text?: string; citation?: Citation }>;
  warnings?: unknown[];
}

export function answerText(answer: Answer): string {
  if (!answer.answer)
    return [
      `No answer that can be cited (${answer.status}).`,
      ...(answer.message ? [answer.message] : []),
      "See what there is with 'akp search'.",
    ].join("\n");
  const sources = [
    ...new Set(
      (answer.claims ?? []).flatMap(({ citation }) =>
        citation?.path
          ? [
              [
                citation.path.replace(/^managed\//u, ""),
                ...(citation.sourceLocation?.page
                  ? [`page ${citation.sourceLocation.page}`]
                  : []),
                ...(citation.trust ? [citation.trust] : []),
              ].join(", "),
            ]
          : [],
      ),
    ),
  ];
  return [
    answer.answer,
    ...(sources.length
      ? [
          "",
          "Sources:",
          ...sources.map((from, index) => `  ${index + 1}. ${from}`),
        ]
      : []),
    ...(answer.warnings?.length
      ? ["", `Warnings: ${answer.warnings.map(String).join(", ")}`]
      : []),
  ].join("\n");
}

/** What the actions of an agent are called in a table. */
const CAN: Readonly<Record<string, string>> = {
  "knowledge:read": "read",
  "knowledge:propose": "propose",
  "source:add": "add sources",
  "model:serve": "do model work",
  "source:write": "add sources",
  "workspace:claim": "work in sessions",
  "knowledge:review": "review",
  "tickets:write": "tickets",
  admin: "administer",
};

/** As it was written from where the command runs. */
const shown = (file: string): string => {
  const relative = path.relative(process.cwd(), file);
  return relative && !relative.startsWith("..") && !path.isAbsolute(relative)
    ? relative
    : file;
};

export const KNOWLEDGE_COMMANDS: readonly CommandSpec[] = [
  {
    path: ["ask"],
    summary: "Ask a question; the answer cites the documents it comes from",
    audience: "AGENT",
    arguments: [
      { name: "question", description: "The question, or - to read it piped" },
    ],
    options: [
      {
        flags: "--language <language>",
        description: "Language of the answer",
        choices: ["es", "en"],
      },
      {
        flags: "--reviewed-only",
        description: "Only from documents a person reviewed",
      },
      {
        flags: "--as-of <when>",
        description: "From the knowledge as it was at a date or revision",
      },
      {
        flags: "--overview",
        description: "For broad questions, from the topics of the base (beta)",
      },
    ],
    output: { text: answerText },
    examples: [
      'akp ask "How many times is a delivery retried?"',
      'akp ask "¿Qué decidimos sobre las colas?" --reviewed-only --format json',
    ],
    run: async (context) => {
      const base = await context.client.base(context.global.base);
      const language =
        option(context, "language") ??
        context.store.current().language ??
        (Intl.DateTimeFormat().resolvedOptions().locale.startsWith("es")
          ? "es"
          : "en");
      const answer = await context.client.call<Answer>("/v1/answer", {
        method: "POST",
        body: {
          query: content(text(context, 0)).trim(),
          spaceId: base.spaceId,
          vaultId: base.id,
          language,
          ...(context.options.reviewedOnly
            ? { minimumTrust: "HUMAN_REVIEWED" }
            : {}),
          ...(option(context, "asOf") ? { asOf: option(context, "asOf") } : {}),
          ...(context.options.overview ? { mode: "OVERVIEW" } : {}),
        },
      });
      // No answer is a result, but a script has to be able to tell.
      if (!answer.answer) process.exitCode = EXIT.NOT_FOUND;
      return answer;
    },
  },
  {
    path: ["base", "list"],
    summary: "The knowledge bases you reach and what you can do in each",
    audience: "AGENT",
    output: {
      rows: "bases",
      columns: [
        { field: "name", title: "name" },
        { field: "key", title: "key" },
        { field: "space", title: "space" },
        { field: "organization", title: "organization" },
        { field: "can", title: "you can" },
      ],
    },
    run: async ({ client }) => ({
      bases: (await client.self()).bases.map((base) => ({
        ...base,
        can: [
          ...new Set(
            base.actions.flatMap((action) =>
              Object.hasOwn(CAN, action) ? [CAN[action]!] : [],
            ),
          ),
        ],
      })),
    }),
  },
  {
    path: ["base", "show"],
    summary: "One base: where it belongs and what you can do in it",
    audience: "AGENT",
    arguments: [
      {
        name: "base",
        description: "Name, key or identifier; the usual one without it",
        required: false,
      },
    ],
    run: async ({ client, args, global }) =>
      client.base(String(args[0] ?? global.base ?? "") || undefined),
  },
  {
    path: ["base", "create"],
    summary: "Create an empty base in a space you administer",
    audience: "PERSON",
    writes: true,
    arguments: [{ name: "name", description: "What it brings together" }],
    options: [
      {
        flags: "--space <space>",
        description: "Its space: name or identifier",
        required: true,
      },
      {
        flags: "--key <key>",
        description: "Its key, from the name without it",
      },
      {
        flags: "--private",
        description: "Only for the people you add one by one",
      },
    ],
    run: async (context) =>
      change(
        context,
        "POST",
        `/v1/spaces/${within(await spaceId(context, String(context.options.space)))}/bases`,
        {
          name: text(context, 0),
          visibility: context.options.private ? "PRIVATE" : "TEAM",
          ...(option(context, "key") ? { key: option(context, "key") } : {}),
        },
      ),
  },
  {
    path: ["source", "add"],
    summary: "Add files or folders; each one becomes a proposal to review",
    audience: "AGENT",
    writes: true,
    arguments: [
      { name: "path", description: "Files and folders", variadic: true },
    ],
    options: [
      {
        flags: "--title <title>",
        description: "Title, when it is a single file",
      },
      {
        flags: "--wait",
        description: "Wait until they are read and their proposals are ready",
      },
      {
        flags: "--timeout <minutes>",
        description: "How long --wait waits",
        number: true,
        default: 30,
      },
      {
        flags: "--local-only",
        description: "Only models of the server itself may read them",
      },
      {
        flags: "--again",
        description: "Add again files that were already added",
      },
    ],
    output: {
      rows: "sources",
      columns: [
        { field: "file", title: "file" },
        { field: "state", title: "state" },
        { field: "jobId", title: "job" },
        { field: "detail", title: "detail" },
      ],
    },
    examples: [
      "akp source add notes.pdf --base course --wait",
      "akp source add ./unit-1 ./unit-2 --dry-run",
    ],
    run: addSources,
  },
  {
    path: ["source", "jobs"],
    summary: "What is being processed and what came of it",
    audience: "AGENT",
    output: {
      rows: "jobs",
      columns: [
        { field: "id", title: "job" },
        { field: "state", title: "state" },
        { field: "created_at", title: "added" },
        { field: "updated_at", title: "last activity" },
      ],
    },
    run: async (context) =>
      context.client.call("/v1/ingest", {
        baseId: (await context.client.base(context.global.base)).id,
      }),
  },
  {
    path: ["source", "job"],
    summary: "One file being processed, step by step",
    audience: "AGENT",
    arguments: [{ name: "job", description: "Identifier of the job" }],
    run: async (context) => {
      const job = await context.client.call<
        Job & Record<string, unknown> & { events?: unknown }
      >(`/v1/ingest/${within(text(context, 0))}`, {
        baseId: (await context.client.base(context.global.base)).id,
      });
      const { id, state, attempts, created_at, updated_at, error, events } =
        job;
      return {
        id,
        state,
        reviewId: job.stage_outputs?.reviewId ?? null,
        attempts,
        created_at,
        updated_at,
        error,
        events,
      };
    },
  },
  {
    path: ["source", "list"],
    summary: "The sources of your bases",
    audience: "PERSON",
    output: {
      rows: "sources",
      columns: [
        { field: "id", title: "id" },
        { field: "title", title: "title" },
        { field: "media_type", title: "type" },
        { field: "status", title: "status" },
        { field: "created_at", title: "added" },
      ],
    },
    run: async ({ client }) => client.call("/v1/sources"),
  },
  {
    path: ["source", "show"],
    summary: "One source, what was read from it and what came out of it",
    audience: "PERSON",
    arguments: [{ name: "source", description: "Identifier of the source" }],
    run: async (context) =>
      context.client.call(`/v1/sources/${within(text(context, 0))}`),
  },
  {
    path: ["doc", "list"],
    summary: "The approved documents of a base",
    audience: "AGENT",
    options: [
      {
        flags: "--query <text>",
        description: "Only with this in title or path",
      },
    ],
    output: {
      rows: "documents",
      columns: [
        { field: "title", title: "title" },
        { field: "type", title: "type" },
        { field: "trust_tier", title: "trust" },
        { field: "path", title: "path" },
        { field: "id", title: "id" },
      ],
    },
    run: async (context) => {
      const base = await context.client.base(context.global.base);
      const query = new URLSearchParams({
        limit: String(Math.min(context.global.limit ?? 100, 100)),
        ...(option(context, "query") ? { q: option(context, "query")! } : {}),
      });
      return context.client.call(`/v1/vaults/${base.id}/documents?${query}`, {
        baseId: base.id,
      });
    },
  },
  {
    path: ["doc", "get"],
    summary: "The full text of a document",
    audience: "AGENT",
    arguments: [
      { name: "document", description: "Identifier, from a search or a list" },
    ],
    output: {
      text: (document: { title: string; body: string; path: string }) =>
        `${document.path}\n\n${document.body}`,
    },
    run: async (context) =>
      context.client.call(`/v1/documents/${within(text(context, 0))}`, {
        baseId: (await context.client.base(context.global.base)).id,
      }),
  },
  {
    path: ["proposal", "create"],
    summary: "Propose a new or corrected document for a person to review",
    audience: "AGENT",
    writes: true,
    arguments: [
      {
        name: "file",
        description: "Markdown file with its header, or - to read it piped",
      },
    ],
    options: [
      {
        flags: "--path <path>",
        description:
          "Where it goes in the base; the same path of an existing document corrects it",
        required: true,
      },
      {
        flags: "--summary <text>",
        description: "What changes, in a sentence",
        required: true,
      },
      { flags: "--reason <text>", description: "Why it is needed" },
    ],
    examples: [
      'akp proposal create retries.md --path 20-knowledge/rules/retries.md --summary "Retry five times"',
    ],
    run: async (context) => {
      const base = await context.client.base(context.global.base);
      const file = text(context, 0);
      return change(context, "POST", "/v1/proposals", {
        spaceId: base.spaceId,
        vaultId: base.id,
        summary: option(context, "summary"),
        changes: [
          {
            path: option(context, "path"),
            content: content(file === "-" ? "-" : `@${file}`),
            ...(option(context, "reason")
              ? { reason: option(context, "reason") }
              : {}),
          },
        ],
      });
    },
  },
  {
    path: ["review", "list"],
    summary: "Proposals and what was decided about them",
    audience: "PERSON",
    options: [
      {
        flags: "--status <status>",
        description: "Only in this state",
        choices: ["PENDING", "CHANGES_REQUESTED", "APPROVED", "REJECTED"],
      },
    ],
    output: {
      rows: "reviews",
      columns: [
        { field: "id", title: "id" },
        { field: "status", title: "status" },
        { field: "impact_manifest.summary", title: "summary" },
        { field: "author_name", title: "author" },
        { field: "vault_name", title: "base" },
        { field: "updated_at", title: "updated" },
      ],
    },
    run: async (context) => {
      const status = option(context, "status");
      return context.client.call(
        `/v1/reviews${status ? `?status=${status}` : ""}`,
      );
    },
  },
  {
    path: ["review", "show"],
    summary: "One proposal with its text and what it affects",
    audience: "PERSON",
    arguments: [{ name: "review", description: "Identifier of the review" }],
    output: {
      text: (review: {
        id: string;
        status: string;
        impact_manifest?: { summary?: string };
        diff?: string;
      }) =>
        `${review.impact_manifest?.summary ?? review.id}\n${review.status}\n\n${review.diff ?? ""}`,
    },
    run: async (context) =>
      context.client.call(`/v1/reviews/${within(text(context, 0))}`),
  },
  ...(["approve", "reject", "request-changes"] as const).map(
    (decision): CommandSpec => ({
      path: ["review", decision],
      summary: {
        approve: "Approve a proposal and publish it",
        reject: "Reject a proposal for good",
        "request-changes": "Send a proposal back to its author",
      }[decision],
      audience: "PERSON",
      writes: true,
      arguments: [{ name: "review", description: "Identifier of the review" }],
      options: [
        { flags: "--reason <text>", description: "Why", required: true },
      ],
      run: async (context) =>
        change(
          context,
          "POST",
          `/v1/reviews/${within(text(context, 0))}/decision`,
          {
            decision: decision.toUpperCase().replace("-", "_"),
            reason: option(context, "reason"),
          },
        ),
    }),
  ),
  {
    path: ["review", "comment"],
    summary: "Comment on a proposal without deciding",
    audience: "PERSON",
    writes: true,
    arguments: [
      { name: "review", description: "Identifier of the review" },
      { name: "comment", description: "What to say" },
    ],
    run: async (context) =>
      change(
        context,
        "POST",
        `/v1/reviews/${within(text(context, 0))}/comments`,
        { body: content(text(context, 1)) },
      ),
  },
  {
    path: ["check", "run"],
    summary: "Check the quality of a base",
    audience: "PERSON",
    writes: true,
    run: async (context) => {
      const base = await context.client.base(context.global.base);
      return change(context, "POST", "/v1/assurance/runs", {
        spaceId: base.spaceId,
        vaultId: base.id,
      });
    },
  },
  {
    path: ["check", "findings"],
    summary: "Problems the checks found",
    audience: "PERSON",
    output: {
      rows: "findings",
      columns: [
        { field: "id", title: "id" },
        { field: "severity", title: "severity" },
        { field: "status", title: "status" },
        { field: "category", title: "topic" },
        { field: "summary", title: "summary" },
      ],
    },
    run: async (context) => {
      const base = await context.client.base(context.global.base);
      return context.client.call(
        `/v1/assurance/findings?${new URLSearchParams({ spaceId: base.spaceId, vaultId: base.id })}`,
      );
    },
  },
];

interface Organizations {
  organizations: Array<{
    id: string;
    slug: string;
    name: string;
    spaces: Array<{ id: string; slug: string; name: string }>;
  }>;
}

const same = (left: string, right: string) =>
  left.trim().toLocaleLowerCase() === right.trim().toLocaleLowerCase();

function onlyOne<T extends { id: string; name: string }>(
  found: readonly T[],
  what: string,
  wanted: string,
  list: string,
): T {
  if (found.length === 1) return found[0]!;
  throw found.length
    ? usage(
        `Several are called ${wanted}.`,
        `Use the identifier of one: ${found.map(({ id }) => id).join(", ")}.`,
      )
    : new CliError({
        code: `${what.toUpperCase()}_NOT_FOUND`,
        message: `There is no ${what} called ${wanted} that you can see.`,
        hint: `Run '${list}' to see them.`,
        exitCode: EXIT.NOT_FOUND,
      });
}

export async function organizationId(
  context: Context,
  wanted?: string,
): Promise<string> {
  const { organizations } =
    await context.client.call<Organizations>("/v1/organizations");
  if (!wanted && organizations.length === 1) return organizations[0]!.id;
  if (!wanted)
    throw usage("Say which organization.", "Use --organization <name>.");
  return onlyOne(
    organizations.filter(
      ({ id, slug, name }) =>
        same(id, wanted) || same(slug, wanted) || same(name, wanted),
    ),
    "organization",
    wanted,
    "akp org list",
  ).id;
}

export async function spaceId(
  context: Context,
  wanted: string,
): Promise<string> {
  const { organizations } =
    await context.client.call<Organizations>("/v1/organizations");
  return onlyOne(
    organizations
      .flatMap(({ spaces }) => spaces)
      .filter(
        ({ id, slug, name }) =>
          same(id, wanted) || same(slug, wanted) || same(name, wanted),
      ),
    "space",
    wanted,
    "akp space list",
  ).id;
}

export { several };
