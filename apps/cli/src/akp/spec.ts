import { Command, Option } from "commander";
import { AkpClient } from "./client.js";
import { ConfigStore } from "./config.js";
import { EXIT, usage } from "./errors.js";
import {
  FORMATS,
  render,
  renderError,
  type OutputOptions,
  type Shape,
} from "./output.js";

/**
 * Who can run a command: an agent of a person, only a person, or anybody
 * without signing in. The server decides; this is what the help says.
 */
export type Audience = "AGENT" | "PERSON" | "ANYONE";

export interface ArgumentSpec {
  name: string;
  description: string;
  required?: boolean;
  variadic?: boolean;
}

export interface OptionSpec {
  /** "--role <role>", "--wait", "--action <action...>". */
  flags: string;
  description: string;
  choices?: readonly string[];
  required?: boolean;
  default?: string | number | boolean;
  number?: boolean;
}

export type Values = Readonly<Record<string, unknown>>;

export interface Context {
  client: AkpClient;
  store: ConfigStore;
  args: readonly (string | string[] | undefined)[];
  options: Values;
  global: GlobalOptions;
  /** What happens meanwhile: standard error, and nothing with --quiet. */
  say: (message: string) => void;
}

export interface CommandSpec {
  /** ["base", "list"] is 'akp base list'. */
  path: readonly [string, ...string[]];
  summary: string;
  audience: Audience;
  /** It changes something, so --dry-run shows the request instead. */
  writes?: boolean;
  arguments?: readonly ArgumentSpec[];
  options?: readonly OptionSpec[];
  examples?: readonly string[];
  output?: Shape;
  /** What it returns is printed; undefined prints nothing. */
  run: (context: Context) => Promise<unknown>;
}

export interface GroupSpec {
  name: string;
  summary: string;
}

export interface GlobalOptions extends OutputOptions {
  base?: string;
  quiet?: boolean;
  dryRun?: boolean;
  configuration?: string;
}

/** The options every command understands, in any position. */
export const GLOBAL_OPTIONS: readonly OptionSpec[] = [
  {
    flags: "--base <base>",
    description: "Knowledge base: its name, key or identifier",
  },
  {
    flags: "--format <format>",
    description:
      "How to print: table for a person, json when nobody is looking",
    choices: FORMATS,
  },
  {
    flags: "--fields <fields>",
    description: "Only these fields, separated by commas (dots go inside)",
  },
  {
    flags: "--filter <filter>",
    description: "Only rows with field=value, field!=value or field~part",
  },
  {
    flags: "--sort-by <field>",
    description: "Order of the rows; -field for the opposite",
  },
  {
    flags: "--limit <rows>",
    description: "At most this many rows",
    number: true,
  },
  { flags: "--quiet", description: "Print only the answer" },
  {
    flags: "--dry-run",
    description: "Show what a change would send, without sending it",
  },
  {
    flags: "--configuration <name>",
    description: "Use this configuration for once",
  },
];

/** Thrown to stop a change when --dry-run asks what it would send. */
export class DryRun extends Error {
  constructor(
    readonly request: {
      method: string;
      route: string;
      body?: unknown;
    },
  ) {
    super("DRY_RUN");
    this.name = "DryRun";
  }
}

export const camel = (flags: string): string =>
  (/--(?:no-)?([a-z][a-z-]*)/u.exec(flags)?.[1] ?? flags).replace(
    /-([a-z])/gu,
    (_, letter: string) => letter.toUpperCase(),
  );

function addOption(command: Command, spec: OptionSpec): void {
  const option = new Option(spec.flags, spec.description);
  if (spec.choices) option.choices([...spec.choices]);
  if (spec.default !== undefined) option.default(spec.default);
  if (spec.required) option.makeOptionMandatory();
  if (spec.number)
    option.argParser((value: string) => {
      const number = Number(value);
      if (!Number.isSafeInteger(number) || number < 0)
        throw usage(
          `${spec.flags.split(" ")[0]} takes a number, not ${value}.`,
        );
      return number;
    });
  command.addOption(option);
}

export interface Terminal {
  interactive: boolean;
  width: number;
  out: (text: string) => void;
  err: (text: string) => void;
  exit: (code: number) => void;
}

export const processTerminal = (): Terminal => ({
  interactive: Boolean(process.stdout.isTTY),
  width: process.stdout.columns || 120,
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
  exit: (code) => {
    process.exitCode = code;
  },
});

/** Prints a failure and sets the exit code that goes with it. */
export function fail(
  error: unknown,
  options: GlobalOptions,
  terminal: Terminal,
): void {
  const structured =
    options.format === undefined
      ? !terminal.interactive
      : options.format !== "table";
  const { text, exitCode } = renderError(error, structured);
  terminal.err(text);
  terminal.exit(exitCode);
}

export interface RuntimeInput {
  terminal?: Terminal;
  /** Tests give their own; otherwise the files of the person. */
  store?: (global: GlobalOptions) => ConfigStore;
  client?: (store: ConfigStore) => AkpClient;
}

/**
 * Adds the commands of the specification to a program. One description makes
 * the command, its help and the listing that programs read.
 */
export function register(
  program: Command,
  groups: readonly GroupSpec[],
  commands: readonly CommandSpec[],
  runtime: RuntimeInput = {},
): void {
  const terminal = runtime.terminal ?? processTerminal();
  const parents = new Map<string, Command>();
  for (const spec of commands) {
    let parent = program;
    for (const [depth, name] of spec.path.slice(0, -1).entries()) {
      const key = spec.path.slice(0, depth + 1).join(" ");
      let group =
        parents.get(key) ??
        parent.commands.find((command) => command.name() === name);
      if (!group) {
        group = parent
          .command(name)
          .description(
            groups.find((entry) => entry.name === key)?.summary ?? "",
          );
      }
      parents.set(key, group);
      parent = group;
    }
    const command = parent.command(spec.path.at(-1)!).description(spec.summary);
    for (const argument of spec.arguments ?? []) {
      const name = `${argument.name}${argument.variadic ? "..." : ""}`;
      command.argument(
        argument.required === false ? `[${name}]` : `<${name}>`,
        argument.description,
      );
    }
    for (const option of spec.options ?? []) addOption(command, option);
    addSharedOptions(command);
    if (spec.examples?.length)
      command.addHelpText(
        "after",
        `\nExamples:\n${spec.examples.map((example) => `  $ ${example}`).join("\n")}`,
      );
    if (spec.audience === "PERSON")
      command.addHelpText(
        "after",
        "\nOnly for a person: sign in with 'akp auth login --as-me'.",
      );
    command.action(async (...received: unknown[]) => {
      const args = received.slice(0, spec.arguments?.length ?? 0) as Array<
        string | string[] | undefined
      >;
      const global = sharedOptions(program, command);
      const own = command.opts<Record<string, unknown>>();
      try {
        const store =
          runtime.store?.(global) ??
          new ConfigStore(undefined, {
            ...process.env,
            ...(global.configuration
              ? { AKP_CONFIGURATION: global.configuration }
              : {}),
          });
        const answer = await spec.run({
          client: runtime.client?.(store) ?? new AkpClient(store),
          store,
          args,
          options: own,
          global,
          say: (message) => {
            if (!global.quiet) terminal.err(message);
          },
        });
        if (answer !== undefined)
          terminal.out(
            render(
              answer,
              spec.output ?? {},
              {
                ...global,
                format: global.format ?? store.current().format,
              },
              terminal,
            ),
          );
      } catch (error) {
        if (error instanceof DryRun) {
          terminal.out(
            render({ dryRun: true, ...error.request }, {}, global, terminal),
          );
          terminal.exit(EXIT.OK);
          return;
        }
        fail(error, global, terminal);
      }
    });
  }
}

/**
 * The shared options are understood before the command and after it. The ones
 * a command already has under the same name stay its own.
 */
export function addSharedOptions(command: Command): void {
  const taken = new Set(command.options.map(({ long }) => long));
  const added: string[] = [];
  for (const spec of GLOBAL_OPTIONS) {
    const long = spec.flags.split(" ")[0]!;
    if (taken.has(long)) continue;
    addOption(command, spec);
    added.push(long);
  }
  // Told once, in 'akp --help', and not again in each command.
  command.configureHelp({
    visibleOptions: (shown) =>
      shown.options.filter(({ long }) => !added.includes(long ?? "")),
  });
  command.addHelpText(
    "after",
    "\nShared options (--base, --format, --filter…) are in 'akp --help'.",
  );
}

export function addGlobalOptions(program: Command): void {
  program.enablePositionalOptions();
  for (const option of GLOBAL_OPTIONS) addOption(program, option);
}

/** The shared options of a run: what is written nearest the end wins. */
export function sharedOptions(
  program: Command,
  command: Command,
): GlobalOptions {
  const own = command.opts<Record<string, unknown>>();
  const shared: Record<string, unknown> = { ...program.opts() };
  for (const spec of GLOBAL_OPTIONS) {
    const name = camel(spec.flags);
    if (own[name] !== undefined) shared[name] = own[name];
  }
  return shared as GlobalOptions;
}

/** Sends a change, or shows it with --dry-run. */
export async function change<T = unknown>(
  context: Context,
  method: string,
  route: string,
  body?: unknown,
  options: {
    baseId?: string;
    sessionId?: string;
    idempotencyKey?: string;
  } = {},
): Promise<T> {
  if (context.global.dryRun)
    throw new DryRun({
      method,
      route,
      ...(body === undefined ? {} : { body }),
    });
  return context.client.call<T>(route, {
    method,
    ...(body === undefined ? {} : { body }),
    ...options,
  });
}

/** An argument that is one text. */
export const text = (context: Context, index: number): string =>
  String(context.args[index] ?? "");

export const option = (context: Context, name: string): string | undefined => {
  const value = context.options[name];
  return value === undefined || value === "" ? undefined : String(value);
};

/** An option that may be repeated or given several values. */
export const several = (context: Context, name: string): string[] => {
  const value = context.options[name];
  return Array.isArray(value)
    ? value.map(String)
    : value === undefined
      ? []
      : [String(value)];
};

export const within = (value: string) => encodeURIComponent(value);
