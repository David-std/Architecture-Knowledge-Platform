import { writeFile } from "node:fs/promises";
import {
  OperationInputError,
  apiOperations,
  operationIsFinal,
  operationReads,
  operationRequest,
  type ApiInput,
  type ApiOperation,
  type InputSchema,
} from "@akp/contracts";
import { CliError, EXIT, usage } from "../errors.js";
import type { Shape } from "../output.js";
import {
  GLOBAL_OPTIONS,
  camel,
  change,
  option,
  text,
  type CommandSpec,
  type Context,
  type OptionSpec,
} from "../spec.js";
import { content, organizationId, spaceId } from "./knowledge.js";
import { session } from "./team.js";

/** Filled in from the base or the session, so nobody has to type them. */
const KNOWN = new Set(["spaceId", "vaultId", "vaultIds", "federated"]);
const RESERVED = new Set([
  ...GLOBAL_OPTIONS.map(({ flags }) => flags.split(" ")[0]!),
  "--help",
  "--version",
  "--input",
  "--output",
  "--yes",
  "--space",
  "--organization",
]);

const kebab = (name: string) =>
  name
    .replace(/_/gu, "-")
    .replace(/([a-z0-9])([A-Z])/gu, "$1-$2")
    .toLowerCase();

const typesOf = (schema: InputSchema): string[] =>
  Array.isArray(schema.type)
    ? schema.type.filter((type) => type !== "null")
    : schema.type
      ? [schema.type]
      : [];

type Reading = "text" | "number" | "boolean" | "list" | "json";

function reading(schema: InputSchema): Reading {
  const [type, ...others] = typesOf(schema);
  if (others.length) return "json";
  if (type === "integer" || type === "number") return "number";
  if (type === "boolean") return "boolean";
  if (type === "string") return "text";
  if (type === "array")
    return schema.items && reading(schema.items) === "text" ? "list" : "json";
  return "json";
}

interface Field extends ApiInput {
  place: "query" | "body";
  reading: Reading;
  flag: string;
}

/** The option of an input. One named like a shared option says whose it is. */
function flagOf(name: string): string {
  const flag = `--${kebab(name)}`;
  return RESERVED.has(flag) ? `--its-${kebab(name)}` : flag;
}

export function fieldsOf(operation: ApiOperation): Field[] {
  const body = Object.entries(operation.body?.properties ?? {}).map(
    ([name, schema]) => ({
      name,
      schema,
      required: operation.body?.required?.includes(name) ?? false,
      ...(schema.description ? { description: schema.description } : {}),
      place: "body" as const,
    }),
  );
  return [
    ...operation.query.map((entry) => ({ ...entry, place: "query" as const })),
    ...body,
  ]
    .filter(({ name }) => !KNOWN.has(name))
    .map((entry) => ({
      ...entry,
      reading: reading(entry.schema),
      flag: flagOf(entry.name),
    }));
}

function optionOf(field: Field): OptionSpec {
  const hint = {
    text: "<text>",
    number: "<number>",
    // Alone it means yes.
    boolean: "[true|false]",
    list: "<text...>",
    json: "<json>",
  }[field.reading];
  const choices =
    field.reading === "boolean"
      ? ["true", "false"]
      : field.reading === "text" &&
          field.schema.enum?.every((value) => typeof value === "string")
        ? (field.schema.enum as string[])
        : undefined;
  return {
    flags: `${field.flag} ${hint}`,
    description: [
      field.description?.replace(/\s+/gu, " ").trim() ||
        (field.reading === "json"
          ? "As JSON, or @file"
          : kebab(field.name)
              .replaceAll("-", " ")
              .replace(/^./u, (letter) => letter.toUpperCase())),
      ...(field.required ? ["(required)"] : []),
    ].join(" "),
    ...(choices ? { choices } : {}),
    ...(field.reading === "number" ? { number: true } : {}),
  };
}

function valueOf(field: Field, given: unknown): unknown {
  if (field.reading === "number") return given;
  if (field.reading === "boolean") return given === true || given === "true";
  if (field.reading === "list")
    return (Array.isArray(given) ? given : [given]).map(String);
  const written = content(String(given));
  if (field.reading === "text") return written;
  try {
    return JSON.parse(written) as unknown;
  } catch {
    throw usage(`${field.flag} takes JSON, or @file with it.`);
  }
}

const mentions = (operation: ApiOperation, name: string) =>
  operation.route.includes(`{${name}}`) ||
  operation.query.some((entry) => entry.name === name) ||
  Boolean(operation.body?.properties?.[name]);

const isSession = (operation: ApiOperation) =>
  operation.route.startsWith("/v1/sessions/{id}");

/** What the operation is about, that only the person can say. */
const argumentsOf = (operation: ApiOperation) =>
  operation.path
    .map(({ name }) => name)
    .filter((name) => !["vaultId", "spaceId", "organizationId"].includes(name))
    .map((name) => ({
      key: name,
      name:
        name === "id"
          ? isSession(operation)
            ? "session"
            : operation.route.split("/")[2]!.replace(/s$/u, "")
          : kebab(name).replace(/-id$/u, ""),
      description:
        name === "id" && isSession(operation)
          ? "Identifier or purpose of the session"
          : "Its identifier, from a list",
    }));

async function run(
  operation: ApiOperation,
  context: Context,
): Promise<unknown> {
  const values: Record<string, string> = {};
  let sessionId: string | undefined;
  let baseId: string | undefined;
  for (const [index, argument] of argumentsOf(operation).entries()) {
    const given = text(context, index);
    if (argument.key === "id" && isSession(operation)) {
      const found = await session(context, given);
      ({ baseId } = found);
      sessionId = found.id;
      values.id = found.id;
    } else values[argument.key] = given;
  }
  const inSpace = mentions(operation, "spaceId");
  const inBase =
    mentions(operation, "vaultId") || mentions(operation, "vaultIds");
  const namedSpace = option(context, "space");
  if (inBase || context.global.base || (inSpace && !namedSpace)) {
    const base = await context.client.base(context.global.base);
    baseId ??= base.id;
    values.vaultId = base.id;
    values.spaceId = base.spaceId;
  }
  if (inSpace && namedSpace)
    values.spaceId = await spaceId(context, namedSpace);
  if (mentions(operation, "organizationId"))
    values.organizationId = await organizationId(
      context,
      option(context, "organization"),
    );
  if (operationIsFinal(operation) && !context.options.yes)
    if (!context.global.dryRun)
      throw usage(
        `This cannot be undone with another command: ${operation.summary}.`,
        "Add --yes to do it, or --dry-run to see what would be sent.",
      );

  const written = option(context, "input");
  const input = written
    ? (JSON.parse(content(written === "-" ? "-" : `@${written}`)) as unknown)
    : {};
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw usage("--input takes a JSON object.");
  const inputs: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(values))
    if (mentions(operation, name) || operation.route.includes(`{${name}}`))
      inputs[name] = value;
  // One base is one base, however the operation prefers to be told.
  if (
    values.vaultId &&
    mentions(operation, "vaultIds") &&
    !mentions(operation, "vaultId")
  )
    inputs.vaultIds = [values.vaultId];
  Object.assign(inputs, input);
  for (const field of fieldsOf(operation)) {
    const given =
      field.name === "limit" && field.place === "query"
        ? context.global.limit
        : context.options[camel(field.flag)];
    if (given !== undefined) inputs[field.name] = valueOf(field, given);
  }
  let request: ReturnType<typeof operationRequest>;
  try {
    request = operationRequest(operation, inputs);
  } catch (error) {
    if (error instanceof OperationInputError)
      throw usage(
        error.code === "MISSING"
          ? `It needs ${error.names.map(flagOf).join(", ")}.`
          : `It does not take ${error.names.join(", ")}.`,
      );
    throw error;
  }
  const { route, body } = request;
  const about = {
    ...(baseId ? { baseId } : {}),
    // Only an agent works from inside a session.
    ...(sessionId && context.client.signedInAs === "AGENT"
      ? { sessionId }
      : {}),
  };
  if (!operationReads(operation))
    return change(context, operation.method, route, body, about);
  const answer = await context.client.send(route, {
    method: operation.method,
    ...(body ? { body } : {}),
    ...about,
  });
  if (/json/u.test(answer.headers.get("content-type") ?? ""))
    return answer.json();
  const target = option(context, "output");
  if (!target)
    throw usage(
      "The answer is a file: say where to keep it.",
      "Use --output <file>.",
    );
  const bytes = new Uint8Array(await answer.arrayBuffer());
  try {
    // Never over what is already there.
    await writeFile(target, bytes, { flag: "wx" });
  } catch {
    throw new CliError({
      code: "FILE_NOT_WRITTEN",
      message: `${target} cannot be written, or it already exists.`,
      exitCode: EXIT.CONFLICT,
    });
  }
  return { file: target, bytes: bytes.length };
}

const guessed: Shape = { guess: true };

function commandOf(operation: ApiOperation): CommandSpec {
  const fields = fieldsOf(operation).filter(
    ({ name, place }) => !(name === "limit" && place === "query"),
  );
  return {
    path: operation.command.split(" ") as [string, ...string[]],
    summary: operation.summary,
    audience: operation.agentAction ? "AGENT" : "PERSON",
    ...(operationReads(operation) ? {} : { writes: true }),
    arguments: argumentsOf(operation).map(({ name, description }) => ({
      name,
      description,
    })),
    options: [
      ...fields.map(optionOf),
      ...(mentions(operation, "spaceId")
        ? [
            {
              flags: "--space <space>",
              description: "Name or identifier; that of the base without it",
            },
          ]
        : []),
      ...(mentions(operation, "organizationId")
        ? [
            {
              flags: "--organization <organization>",
              description: "Name or identifier; the only one without it",
            },
          ]
        : []),
      ...(operation.body
        ? [
            {
              flags: "--input <file>",
              description: "The whole body as JSON, or - to read it piped",
            },
          ]
        : []),
      ...(operation.method === "GET"
        ? [
            {
              flags: "--output <file>",
              description: "Where to keep the answer, when it is a file",
            },
          ]
        : []),
      ...(operationIsFinal(operation)
        ? [{ flags: "--yes", description: "Do it without asking" }]
        : []),
    ],
    output: guessed,
    run: (context) => run(operation, context),
  };
}

/** A command for each operation that has none written by hand. */
export function operationCommands(
  taken: ReadonlySet<string>,
): readonly CommandSpec[] {
  const made = new Set<string>();
  return apiOperations().flatMap((operation) => {
    if (taken.has(operation.command) || made.has(operation.command)) return [];
    made.add(operation.command);
    return [commandOf(operation)];
  });
}
