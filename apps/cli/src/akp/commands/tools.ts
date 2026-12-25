import type { Command, Option } from "commander";
import { usage } from "../errors.js";
import {
  GLOBAL_OPTIONS,
  change,
  several,
  text,
  type CommandSpec,
} from "../spec.js";
import { content } from "./knowledge.js";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

/** "count:=3" is a number, "name=Ana" a text, "tags[]=a" one of a list. */
export function fieldsToBody(fields: readonly string[]): object {
  const body: Record<string, unknown> = {};
  for (const field of fields) {
    const parts = /^([\w.-]+)(\[\])?(:)?=([\s\S]*)$/u.exec(field);
    if (!parts)
      throw usage(
        `The field ${JSON.stringify(field)} is not understood.`,
        "Write name=text, name:=json or name[]=text.",
      );
    const [, name, list, json, raw] = parts;
    if (["__proto__", "constructor", "prototype"].includes(name!))
      throw usage(`A field cannot be called ${name}.`);
    let value: unknown = raw!.startsWith("@") ? content(raw!) : raw;
    if (json)
      try {
        value = JSON.parse(String(value));
      } catch {
        throw usage(`The value of ${name} is not JSON.`);
      }
    if (list) {
      const held = body[name!];
      body[name!] = [...(Array.isArray(held) ? held : []), value];
    } else body[name!] = value;
  }
  return body;
}

interface Described {
  command: string;
  summary: string;
  audience?: string;
  changes?: boolean;
  arguments: Array<{
    name: string;
    description: string;
    required: boolean;
    several: boolean;
  }>;
  options: Array<{
    flags: string;
    description: string;
    required: boolean;
    choices?: readonly string[];
    default?: unknown;
  }>;
  examples?: readonly string[];
}

const globals = new Set(GLOBAL_OPTIONS.map(({ flags }) => flags));

const describeOption = (option: Option) => ({
  flags: option.flags,
  description: option.description,
  required: option.mandatory,
  ...(option.argChoices ? { choices: option.argChoices } : {}),
  ...(option.defaultValue === undefined
    ? {}
    : { default: option.defaultValue as unknown }),
});

/** Every command that can be run, read from the program itself. */
export function describe(
  program: Command,
  specs: readonly CommandSpec[],
): Described[] {
  const found: Described[] = [];
  const visit = (command: Command, path: readonly string[]) => {
    const spec = specs.find(
      ({ path: own }) => own.join(" ") === path.join(" "),
    );
    const leaf = command.commands.length === 0 || spec !== undefined;
    if (path.length && leaf)
      found.push({
        command: `akp ${path.join(" ")}`,
        summary: command.description(),
        ...(spec ? { audience: spec.audience } : {}),
        ...(spec?.writes ? { changes: true } : {}),
        arguments: command.registeredArguments.map((argument) => ({
          name: argument.name(),
          description: argument.description,
          required: argument.required,
          several: argument.variadic,
        })),
        options: command.options
          .filter(({ flags }) => !globals.has(flags))
          .map(describeOption),
        ...(spec?.examples ? { examples: spec.examples } : {}),
      });
    for (const child of command.commands) visit(child, [...path, child.name()]);
  };
  visit(program, []);
  return found;
}

const EXIT_CODES = {
  0: "done",
  1: "failed",
  2: "written wrongly or refused as invalid",
  3: "not signed in",
  4: "not allowed",
  5: "not found, or no answer that can be cited",
  6: "conflict with the current state",
  7: "the server does not answer",
  8: "time ran out while waiting",
};

function script(shell: string, program: Command): string {
  const tree: Record<string, string[]> = {};
  const visit = (command: Command, path: readonly string[]) => {
    const words = [
      ...command.commands.map((child) => child.name()),
      ...command.options.flatMap(({ long }) => (long ? [long] : [])),
    ];
    if (words.length) tree[path.join(" ")] = words;
    for (const child of command.commands) visit(child, [...path, child.name()]);
  };
  visit(program, []);
  const entries = Object.entries(tree);
  if (shell === "powershell")
    return [
      "Register-ArgumentCompleter -Native -CommandName akp -ScriptBlock {",
      "  param($word, $ast, $position)",
      "  $tree = @{",
      ...entries.map(
        ([path, words]) =>
          `    '${path}' = @(${words.map((word) => `'${word}'`).join(",")})`,
      ),
      "  }",
      "  $path = @($ast.CommandElements | Select-Object -Skip 1 | ForEach-Object { \"$_\" } | Where-Object { $_ -notlike '-*' -and $_ -ne $word })",
      "  while ($path.Count -gt 0 -and -not $tree.ContainsKey($path -join ' ')) { $path = @($path | Select-Object -SkipLast 1) }",
      "  $tree[($path -join ' ')] | Where-Object { $_ -like \"$word*\" } | ForEach-Object { [System.Management.Automation.CompletionResult]::new($_) }",
      "}",
    ].join("\n");
  const cases = entries
    .map(([path, words]) => `    "${path}") words="${words.join(" ")}" ;;`)
    .join("\n");
  const body = [
    "_akp() {",
    '  local word="${COMP_WORDS[COMP_CWORD]}" path="" words="" item',
    '  for item in "${COMP_WORDS[@]:1:COMP_CWORD-1}"; do [[ $item == -* ]] || path="${path:+$path }$item"; done',
    '  while :; do case "$path" in',
    cases,
    "    esac",
    '    [[ -n $words || -z $path ]] && break; [[ $path == *" "* ]] && path="${path% *}" || path=""; done',
    '  COMPREPLY=($(compgen -W "$words" -- "$word"))',
    "}",
    "complete -o default -F _akp akp",
  ].join("\n");
  return shell === "zsh"
    ? `autoload -U +X bashcompinit && bashcompinit\n${body}`
    : body;
}

/** Commands about the CLI itself; they need the whole program to describe it. */
export function toolCommands(
  program: Command,
  all: () => readonly CommandSpec[],
): readonly CommandSpec[] {
  return [
    {
      path: ["api"],
      summary: "Call any route of the API with your credential",
      audience: "AGENT",
      writes: true,
      arguments: [
        { name: "method", description: METHODS.join(", ") },
        { name: "route", description: "Such as /v1/reviews?status=PENDING" },
      ],
      options: [
        {
          flags: "--field <field...>",
          description: "name=text, name:=json, name[]=text; @file reads a file",
        },
        {
          flags: "--input <file>",
          description: "The whole body as JSON: a file, or - to read it piped",
        },
      ],
      examples: [
        "akp api GET /v1/status",
        'akp api POST /v1/search --field query="retries" --field limit:=5 --base notes',
      ],
      run: async (context) => {
        const method = text(context, 0).toUpperCase();
        // Git Bash on Windows turns "/v1/x" into "C:/Program Files/Git/v1/x".
        const route = text(context, 1)
          .replace(/^[A-Za-z]:\/.*?(?=\/v1\/)/u, "")
          .replace(/^v1\//u, "/v1/");
        if (!METHODS.includes(method))
          throw usage(`The method is one of ${METHODS.join(", ")}.`);
        if (!/^\/v1\/[^\s\\]*$/u.test(route) || route.includes(".."))
          throw usage("The route starts with /v1/.");
        const input = context.options.input;
        const fields = several(context, "field");
        if (input && fields.length)
          throw usage("Use --input or --field, not both.");
        let body: unknown = input
          ? JSON.parse(content(input === "-" ? "-" : `@${String(input)}`))
          : fields.length
            ? fieldsToBody(fields)
            : undefined;
        const agent = context.client.signedInAs === "AGENT";
        const base =
          agent || context.global.base
            ? await context.client.base(context.global.base)
            : null;
        // An agent always works in a base: it is said for it.
        if (base && body && typeof body === "object")
          body = { spaceId: base.spaceId, vaultId: base.id, ...body };
        return method === "GET"
          ? context.client.call(route, base ? { baseId: base.id } : {})
          : change(
              context,
              method,
              route,
              body,
              base ? { baseId: base.id } : {},
            );
      },
    },
    {
      path: ["commands"],
      summary: "Every command with its options, for a program to read",
      audience: "ANYONE",
      output: {
        rows: "commands",
        columns: [
          { field: "command", title: "command" },
          { field: "summary", title: "summary" },
          { field: "audience", title: "for" },
        ],
      },
      examples: ["akp commands --format json --filter audience=AGENT"],
      run: async () => ({
        version: program.version(),
        exitCodes: EXIT_CODES,
        globalOptions: GLOBAL_OPTIONS,
        commands: describe(program, all()),
      }),
    },
    {
      path: ["completion"],
      summary: "Script that completes commands with the Tab key",
      audience: "ANYONE",
      arguments: [{ name: "shell", description: "bash, zsh or powershell" }],
      output: { text: (value: { script: string }) => value.script },
      examples: [
        "akp completion powershell --format table >> $PROFILE",
        "akp completion bash --format table > ~/.akp-completion && source ~/.akp-completion",
      ],
      run: async (context) => {
        const shell = text(context, 0);
        if (!["bash", "zsh", "powershell"].includes(shell))
          throw usage("The shell is bash, zsh or powershell.");
        return { shell, script: script(shell, program) };
      },
    },
  ];
}
