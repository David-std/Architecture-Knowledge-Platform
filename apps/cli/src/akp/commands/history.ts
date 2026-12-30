import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import {
  historyNewsText,
  type HistoryNewsText,
  conversationMarkdown,
  withoutCredentials,
  type HistoryMessage,
} from "@akp/contracts";
import { conversationsOf, saidIn, titleOf } from "../conversations.js";
import { CliError, EXIT, usage } from "../errors.js";
import { change, option, type CommandSpec, type Context } from "../spec.js";

/**
 * The latest ones of this repository in which a person and an assistant
 * speak: the helpers of an assistant keep theirs beside, and are not one.
 */
async function talksHere(limit: number) {
  const talks: Array<{
    file: string;
    changedAt: Date | null;
    messages: HistoryMessage[];
    session: string | null;
  }> = [];
  for (const { file, changedAt } of await conversationsOf(
    process.cwd(),
    homedir(),
  )) {
    const { messages, session } = await saidIn(file);
    if (new Set(messages.map(({ by }) => by)).size === 2)
      talks.push({ file, changedAt, messages, session });
    if (talks.length === limit) break;
  }
  return talks;
}

async function importConversation(context: Context): Promise<unknown> {
  const given = context.args[0] ? path.resolve(String(context.args[0])) : null;
  if (given && !existsSync(given)) throw usage(`${given} does not exist.`);
  const found = given
    ? [{ file: given, changedAt: null, ...(await saidIn(given)) }]
    : await talksHere(context.options.list ? 20 : 1);
  if (context.options.list)
    return {
      conversations: found.map(({ file, changedAt, messages }) => ({
        file,
        changedAt: changedAt?.toISOString() ?? null,
        messages: messages.length,
        title: messages.length ? titleOf(messages) : "",
      })),
    };
  const [chosen] = found;
  if (!chosen)
    throw new CliError({
      code: "NO_CONVERSATION_HERE",
      message: "No assistant of this computer keeps a conversation of here.",
      hint: "Run it inside the repository, or say the file: akp history import <file>",
      exitCode: EXIT.NOT_FOUND,
    });
  const { file, messages: all, session } = chosen;
  if (!all.length)
    throw new CliError({
      code: "NOT_A_CONVERSATION",
      message: `${file} has no conversation that AKP can read.`,
      hint: "It reads a JSON list of messages, a log with an object in each line, and Markdown exported by AKP.",
      exitCode: EXIT.USAGE,
    });
  const output = option(context, "output");
  if (output) {
    let linesLeftOut = 0;
    const page = conversationMarkdown(
      {
        title: option(context, "title") ?? titleOf(all),
        messages: all.map((one) => {
          const { text, removed } = withoutCredentials(one.text);
          linesLeftOut += removed;
          return { ...one, text };
        }),
      },
      context.options.english ? "en" : "es",
    );
    writeFileSync(output, `${page}\n`);
    return { file: path.resolve(output), messages: all.length, linesLeftOut };
  }
  context.say(
    `${all.length} messages of ${path.basename(file)}, without what the tools did`,
  );
  const base = await context.client.base(context.global.base);
  const sent = {
    vaultId: base.id,
    title: option(context, "title") ?? titleOf(all),
    visibility: context.options.share ? "TEAM" : "ME",
    ...(session ? { session } : {}),
  };
  return change(
    context,
    "POST",
    "/v1/history-conversations",
    {
      ...sent,
      messages: context.global.dryRun ? `(${all.length} messages)` : all,
    },
    { baseId: base.id },
  );
}

/** What is new for the person, and that they are up to date with it. */
async function sync(context: Context): Promise<unknown> {
  const base = await context.client.base(context.global.base);
  const since = option(context, "since");
  const news = await context.client.call<HistoryNewsText>(
    `/v1/history-news?${new URLSearchParams({ vaultId: base.id, ...(since ? { since: new Date(since).toISOString() } : {}) })}`,
    { baseId: base.id },
  );
  if (!since && !context.global.dryRun)
    await context.client.call("/v1/history-news/seen", {
      method: "POST",
      body: { vaultId: base.id, until: news.until },
      baseId: base.id,
    });
  return context.global.format ? news : historyNewsText(news);
}

export const HISTORY_COMMANDS: readonly CommandSpec[] = [
  {
    path: ["sync"],
    summary: "What was approved and done since you were last up to date",
    audience: "AGENT",
    options: [
      {
        flags: "--since <date>",
        description: "From that day, without noting it as read",
      },
    ],
    examples: ["akp sync", "akp sync --since 2026-01-01"],
    run: sync,
  },
  {
    path: ["history", "import"],
    summary:
      "Keep a conversation with an assistant, or bring it up to date; only you see it",
    audience: "AGENT",
    writes: true,
    arguments: [
      {
        name: "file",
        description:
          "Its file; without it, the latest one of this repository on this computer",
        required: false,
      },
    ],
    options: [
      { flags: "--title <title>", description: "Its title" },
      {
        flags: "--output <file>",
        description:
          "Write it as a page to share instead, without sending it to AKP",
      },
      {
        flags: "--english",
        description: "The headings of that page in English",
      },
      { flags: "--share", description: "Whoever reads the base sees it too" },
      {
        flags: "--list",
        description: "Only say which ones there are of this repository",
      },
    ],
    examples: [
      "akp history import",
      "akp history import --list",
      "akp history import --output chat.md",
      'akp history import export.json --title "The queue of payments"',
    ],
    run: importConversation,
  },
];
