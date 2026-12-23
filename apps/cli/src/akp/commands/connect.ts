import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { AkpClient } from "../client.js";
import { CliError, EXIT, usage } from "../errors.js";
import { option, text, type CommandSpec, type Context } from "../spec.js";
import { serverOf, signIn } from "./account.js";

const NAME = "akp";

/**
 * How a program is told of a server, from what its own help says of
 * '<program> mcp add'. Null when it is told in some way not known here.
 */
export function stepsFor(help: string, url: string): string[][] | null {
  if (/--transport\b/u.test(help))
    return [
      [
        "mcp",
        "add",
        "--transport",
        "http",
        ...(/--scope\b/u.test(help) ? ["--scope", "user"] : []),
        NAME,
        url,
      ],
    ];
  if (/--url\b/u.test(help))
    return [
      ["mcp", "add", NAME, "--url", url],
      ["mcp", "login", NAME],
    ];
  return null;
}

function connect(context: Context): unknown {
  const program = text(context, 0);
  if (!/^[A-Za-z0-9][\w.-]{0,60}$/u.test(program))
    throw usage("Say the command that starts the assistant, without a path.");
  const { server } = context.client;
  const url = `${server}/mcp`;
  const byHand = `Add a remote MCP server with the address ${url}, or one that runs: npx -y ${server}/cli/akp.tgz mcp --server ${server}`;
  // On Windows these programs are scripts, which only a shell starts. What is
  // given to it is the name checked above and an address that is an origin.
  const windows = process.platform === "win32";
  const start = (step: string[], shown: boolean) =>
    spawnSync(
      windows ? [program, ...step].join(" ") : program,
      windows ? [] : step,
      {
        shell: windows,
        ...(shown
          ? { stdio: ["inherit", 2, 2] }
          : { encoding: "utf8", timeout: 30_000 }),
      },
    );
  const help = start(["mcp", "add", "--help"], false);
  const steps =
    help.status === 0
      ? stepsFor(`${String(help.stdout)}${String(help.stderr)}`, url)
      : null;
  if (!steps)
    throw new CliError({
      code: "APPLICATION_NOT_KNOWN",
      message: `${program} is not installed here, or does not take servers with 'mcp add'.`,
      hint: byHand,
      exitCode: EXIT.NOT_FOUND,
    });
  const commands = steps.map((step) => [program, ...step].join(" "));
  if (context.global.dryRun) return { address: url, commands };
  for (const [index, step] of steps.entries()) {
    context.say(`$ ${commands[index]}`);
    if (start(step, true).status !== 0)
      throw new CliError({
        code: "APPLICATION_NOT_CONNECTED",
        message: `${commands[index]} did not finish.`,
        hint: `Was ${NAME} there already? ${byHand}`,
      });
  }
  return {
    connected: program,
    address: url,
    next: "The first time it uses AKP it opens the console, where you approve it. If it does not, sign in from its list of MCP servers.",
  };
}

/** The messages of an answer, be it one JSON or a stream of events. */
export function messagesOf(contentType: string, body: string): string[] {
  if (!contentType.includes("text/event-stream"))
    return body.trim() ? [JSON.stringify(JSON.parse(body))] : [];
  return body
    .split(/\r?\n\r?\n/u)
    .map((event) =>
      event
        .split(/\r?\n/u)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /u, ""))
        .join("\n"),
    )
    .filter((data) => data.trim());
}

/**
 * An MCP server that runs in this computer, for applications that only start
 * programs: what they say goes to AKP with the connection of 'akp auth login'.
 */
async function serve(context: Context): Promise<void> {
  // Signing in remembers the address it is given; otherwise it is done here.
  const server = option(context, "server");
  if (!context.store.credential()) await signIn(context, { browser: true });
  else if (server) context.store.set("server", serverOf(server));
  const client = new AkpClient(context.store);
  const write = (message: string): void => {
    process.stdout.write(`${message}\n`);
  };
  const pending = new Set<Promise<void>>();
  const handle = async (line: string): Promise<void> => {
    let message: { id?: unknown };
    try {
      message = JSON.parse(line) as { id?: unknown };
    } catch {
      return write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "This is not JSON." },
        }),
      );
    }
    try {
      const answer = await client.send("/mcp", {
        method: "POST",
        body: message,
        asConnection: true,
        accept: "application/json, text/event-stream",
      });
      for (const said of messagesOf(
        answer.headers.get("content-type") ?? "",
        await answer.text(),
      ))
        write(said);
    } catch (error) {
      // A notification has no id, and nobody waits for its answer.
      if (message.id !== undefined)
        write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            error: {
              code: -32000,
              message:
                error instanceof CliError
                  ? `${error.message}${error.hint ? ` ${error.hint}` : ""}`
                  : "AKP did not answer.",
            },
          }),
        );
    }
  };
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue;
    const task = handle(line).finally(() => pending.delete(task));
    pending.add(task);
  }
  await Promise.all(pending);
}

export const CONNECT_COMMANDS: readonly CommandSpec[] = [
  {
    path: ["connect"],
    summary: "Add AKP to an assistant, which then signs in by itself",
    audience: "ANYONE",
    arguments: [
      {
        name: "program",
        description: "The command that starts the assistant",
      },
    ],
    examples: ["akp connect <assistant> --dry-run"],
    run: async (context) => connect(context),
  },
  {
    path: ["mcp"],
    summary: "Be an MCP server, for applications that start a program",
    audience: "AGENT",
    options: [
      {
        flags: "--server <url>",
        description: "Address of AKP; it is remembered",
      },
    ],
    examples: [
      "npx -y https://akp.example.com/cli/akp.tgz mcp --server https://akp.example.com",
    ],
    run: serve,
  },
];
