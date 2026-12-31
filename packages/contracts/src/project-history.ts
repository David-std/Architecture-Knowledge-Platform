import { z } from "zod";
import { credentialKinds } from "./credential-screen.js";

/**
 * The history of a project: what was done and why, written by whoever did it
 * as they go. Not approved knowledge: it is used at once and says so.
 */

const Words = (longest: number) => z.string().trim().min(1).max(longest);

export const HISTORY_REFERENCES = [
  "COMMIT",
  "PULL_REQUEST",
  "FILE",
  "DOCUMENT",
  "LINK",
] as const;

export const HistoryDecision = z
  .object({
    decision: Words(2_000).describe("What was decided, in one or two phrases."),
    why: Words(6_000).describe("The reasons, with the evidence there was."),
    decidedBy: z
      .enum(["PERSON", "AGENT"])
      .describe("Who took it: the person, or the assistant on its own."),
    leftAside: z
      .array(z.object({ option: Words(1_000), why: Words(3_000) }).strict())
      .max(20)
      .default([])
      .describe("What was considered or tried and not done, and why."),
  })
  .strict();
export type HistoryDecision = z.infer<typeof HistoryDecision>;

export const HistoryContent = z
  .object({
    asked: Words(20_000)
      .optional()
      .describe(
        "What the person asked for and what they said on the way, in their sense.",
      ),
    done: Words(60_000).describe(
      "What was done and how, in full sentences for somebody who was not there. Markdown.",
    ),
    results: Words(40_000)
      .optional()
      .describe(
        "What came out: measures before and after, tests, what failed. Markdown.",
      ),
    decisions: z.array(HistoryDecision).max(40).default([]),
    pending: Words(10_000).optional().describe("What is left, and why."),
    references: z
      .array(
        z
          .object({
            kind: z.enum(HISTORY_REFERENCES),
            value: Words(500),
          })
          .strict(),
      )
      .max(100)
      .default([])
      .describe("Commits, pull requests, files, documents and links."),
  })
  .strict();
export type HistoryContent = z.infer<typeof HistoryContent>;

export const HISTORY_VISIBILITIES = ["ME", "TEAM"] as const;
const Visibility = z.enum(HISTORY_VISIBILITIES);
const When = z.string().datetime({ offset: true });

export const HistoryEntryWrite = z
  .object({
    vaultId: z.string().guid(),
    title: Words(200),
    content: HistoryContent,
    visibility: Visibility.default("TEAM").describe(
      "TEAM: whoever reads the base. ME: only the person and their assistants.",
    ),
    happenedAt: When.optional(),
    conversationId: z.string().guid().optional(),
  })
  .strict();
export type HistoryEntryWrite = z.infer<typeof HistoryEntryWrite>;

export const HistoryEntryChange = z
  .object({
    title: Words(200).optional(),
    content: HistoryContent.optional(),
    visibility: Visibility.optional(),
  })
  .strict()
  .refine((change) => Object.values(change).some((one) => one !== undefined));

export const HistoryMessage = z
  .object({
    by: z.enum(["PERSON", "AGENT"]),
    at: When.nullable().default(null),
    text: z.string().trim().min(1).max(200_000),
  })
  .strict();
export type HistoryMessage = z.infer<typeof HistoryMessage>;

export const HISTORY_CONVERSATION_CHARACTERS = 20_000_000;
export const HistoryConversationWrite = z
  .object({
    vaultId: z.string().guid(),
    title: Words(200),
    messages: z.array(HistoryMessage).min(1).max(100_000),
    visibility: Visibility.default("ME"),
    session: Words(200)
      .optional()
      .describe(
        "The code its client gives it: the same one is brought up to date.",
      ),
  })
  .strict()
  .refine(
    ({ messages }) =>
      messages.reduce((sum, { text }) => sum + text.length, 0) <=
      HISTORY_CONVERSATION_CHARACTERS,
    { message: "CONVERSATION_TOO_LONG" },
  );

/** How what is proposed stands beside something that is already approved. */
export const HISTORY_VERDICTS = [
  "AGREES",
  "AMENDS",
  "REPLACES",
  "CONTRADICTS",
  "UNRELATED",
] as const;
export const HistoryProposal = z
  .object({
    decisions: z
      .array(z.number().int().min(0).max(39))
      .min(1)
      .max(20)
      .optional()
      .describe(
        "Which decisions of the entry, from 0; all that are not proposed yet without it. Those that need each other go together: one review approves them all.",
      ),
    kind: z.enum(["decision", "policy"]).default("decision"),
    evaluation: z
      .array(
        z
          .object({
            documentId: z.string().guid(),
            verdict: z
              .enum(HISTORY_VERDICTS)
              .describe(
                "AGREES: both hold. AMENDS: a part of the document changes; give its whole text as it should be in newText. REPLACES: none of the document holds any more; it stops being in force once this is approved. CONTRADICTS: they cannot both hold and it is not settled which does; AKP refuses it until your person settles it. UNRELATED: it speaks of something else.",
              ),
            why: Words(2_000),
            newText: Words(100_000)
              .optional()
              .describe(
                "Only for AMENDS: the whole Markdown text of the document as it should be, without its frontmatter.",
              ),
          })
          .strict()
          .refine(
            ({ verdict, newText }) => (verdict === "AMENDS") === !!newText,
            { message: "AMENDS_NEEDS_NEW_TEXT" },
          ),
      )
      .max(50)
      .default([]),
  })
  .strict();
export type HistoryProposal = z.infer<typeof HistoryProposal>;

const LINE_LEFT_OUT = "[…]";

/** A text without the lines that carry a credential. */
export function withoutCredentials(text: string): {
  text: string;
  removed: number;
} {
  if (!credentialKinds(text).length) return { text, removed: 0 };
  // A private key is of several lines, all of them the key.
  let clean = text.replace(
    /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z]+ )*PRIVATE KEY-----|$)/gu,
    LINE_LEFT_OUT,
  );
  let removed = clean === text ? 0 : 1;
  clean = clean
    .split("\n")
    .map((line) => {
      if (!credentialKinds(line).length) return line;
      removed += 1;
      return LINE_LEFT_OUT;
    })
    .join("\n");
  return { text: clean, removed };
}

type Loose = Record<string, unknown>;
const looseOf = (value: unknown): Loose | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Loose)
    : null;

/** The words of a message, without what its tools were given and gave back. */
function wordsOfMessage(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value))
    return value.map(wordsOfMessage).filter(Boolean).join("\n\n");
  const one = looseOf(value);
  if (!one) return "";
  if (
    typeof one.type === "string" &&
    /tool|function|thinking|reasoning/iu.test(one.type)
  )
    return "";
  return wordsOfMessage(one.text ?? one.content ?? one.parts ?? "");
}

const PERSON = /^(?:user|human|person)$/iu;
const AGENT = /^(?:assistant|agent|model|bot|ai)$/iu;
/** Neither of the two: what a client or its tools write in between. */
const NOBODY =
  /system|developer|tool|function|info|error|warn|event|meta|summary/iu;

/**
 * One message, in the shapes that clients keep theirs in: by itself, inside
 * `message` or `payload`, and with who says it as a role, a sender, an author
 * or a type. In a list of messages somebody who is not the person is the
 * agent, whatever name it has; a log has lines that are not messages.
 */
function messageOf(value: unknown, inList: boolean): HistoryMessage | null {
  const outer = looseOf(value);
  // What a client writes for itself, and what its helpers say among them.
  if (!outer || outer.isMeta || outer.isSidechain || outer.isCompactSummary)
    return null;
  const inner = looseOf(outer.message) ?? looseOf(outer.payload) ?? outer;
  const said =
    inner.role ??
    looseOf(inner.author)?.role ??
    inner.sender ??
    outer.by ??
    outer.type;
  if (typeof said !== "string") return null;
  const by = PERSON.test(said)
    ? "PERSON"
    : AGENT.test(said) || (inList && !NOBODY.test(said))
      ? "AGENT"
      : null;
  const text = wordsOfMessage(inner.content ?? inner.text ?? outer.text)
    // What a client adds to the message of a person, in its own marks.
    .replace(/<([a-z]+(?:[-_][a-z]+)+)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gu, "")
    .trim();
  if (!by || !text) return null;
  const at =
    outer.at ?? outer.timestamp ?? outer.created_at ?? inner.create_time;
  const date =
    typeof at === "string"
      ? new Date(at)
      : typeof at === "number"
        ? new Date(at < 1e12 ? at * 1000 : at)
        : null;
  return {
    by,
    at: date && !Number.isNaN(date.getTime()) ? date.toISOString() : null,
    text: text.slice(0, 200_000),
  };
}

/** Why a proposal comes back when another one changed the same documents. */
export const PUBLICATION_CONFLICT_REASON =
  "Canonical knowledge changed the same files after this draft; revise it against the current revision.";

/** Whether a file has several conversations, and not the messages of one. */
export function conversationsIn(text: string): number {
  const whole = parsed(text.replace(/^\uFEFF/u, "").trim());
  return Array.isArray(whole)
    ? whole.filter((one) => looseOf(one) && listIn(one)).length
    : 0;
}

/** The list of messages a file has, whatever it is called. */
function listIn(value: unknown): unknown[] | null {
  if (Array.isArray(value))
    // A file with the only conversation inside a list.
    return value.length === 1 ? (listIn(value[0]) ?? value) : value;
  const whole = looseOf(value);
  if (!whole) return null;
  const list = whole.messages ?? whole.chat_messages;
  if (Array.isArray(list)) return list;
  const tree = looseOf(whole.mapping);
  // A tree of messages, each with its moment.
  return tree
    ? Object.values(tree)
        .map((node) => looseOf(node)?.message)
        .filter((one) => looseOf(one))
        .sort(
          (left, right) =>
            Number(looseOf(left)!.create_time ?? 0) -
            Number(looseOf(right)!.create_time ?? 0),
        )
    : null;
}

const TURN = /^## (Persona|Agente|Person|Agent)(?: · (\S+))?\s*$/u;

/** A conversation as `conversationMarkdown` writes it. */
function fromMarkdown(text: string): HistoryMessage[] {
  const messages: HistoryMessage[] = [];
  let fence = false;
  for (const line of text.split(/\r?\n/u)) {
    if (/^\s*(?:```|~~~)/u.test(line)) fence = !fence;
    const turn = fence ? null : TURN.exec(line);
    if (turn)
      messages.push({
        by: turn[1]!.startsWith("Person") ? "PERSON" : "AGENT",
        at:
          turn[2] && !Number.isNaN(Date.parse(turn[2]))
            ? new Date(turn[2]).toISOString()
            : null,
        text: "",
      });
    else if (messages.length) messages.at(-1)!.text += `${line}\n`;
  }
  return messages
    .map((one) => ({ ...one, text: one.text.trim() }))
    .filter(({ text: words }) => words);
}

/** How a client names the conversation a line or a file is of. */
function sessionOf(value: unknown): string | null {
  const outer = looseOf(
    Array.isArray(value) && value.length === 1 ? value[0] : value,
  );
  if (!outer) return null;
  const inner = looseOf(outer.payload);
  const meta = /session/iu.test(String(outer.type ?? "")) ? inner : null;
  const whole = listIn(outer) ? outer : null;
  for (const one of [
    outer.sessionId,
    outer.session_id,
    outer.conversation_id,
    outer.conversationId,
    meta?.id,
    meta?.session_id,
    whole?.uuid,
    whole?.id,
  ])
    if (typeof one === "string" && one.trim() && one.length <= 200)
      return one.trim();
  return null;
}

/** Messages in order; the pieces of one turn are joined. */
function collect() {
  const messages: HistoryMessage[] = [];
  return {
    messages,
    add(value: unknown, inList = false): void {
      const next = messageOf(value, inList);
      if (!next) return;
      const last = messages.at(-1);
      // One turn may come in several pieces, with the tools between them.
      if (last?.by === next.by && last.text.length + next.text.length < 200_000)
        last.text += `\n\n${next.text}`;
      else messages.push(next);
    },
  };
}

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

/**
 * The messages of a conversation kept in a file: a JSON list of messages, an
 * object that has one, a log with an object in each line, or Markdown as it
 * is exported here. Only what was said, not what the tools did.
 */
export function readConversation(text: string): HistoryMessage[] {
  const clean = text.replace(/^\uFEFF/u, "").trim();
  const found = collect();
  const whole = parsed(clean);
  if (whole === undefined) {
    if (!clean.startsWith("{")) return fromMarkdown(clean);
    for (const line of clean.split(/\r?\n/u)) found.add(parsed(line));
    return found.messages;
  }
  const list = listIn(whole);
  if (list) for (const one of list) found.add(one, true);
  else found.add(whole);
  return found.messages;
}

/**
 * The same as it arrives, line by line: the log of a long piece of work has
 * hundreds of megabytes of what its tools gave back, and little that was
 * said. `kept` is how much has to be held in memory until the end.
 */
export function conversationReader(): {
  line: (line: string) => void;
  kept: () => number;
  /** The code its client gives it, when the file says it. */
  session: () => string | null;
  /** How many conversations it has, when it is an export of many. */
  conversations: () => number;
  end: () => HistoryMessage[];
} {
  const found = collect();
  const lines: string[] = [];
  let kept = 0;
  let log: boolean | null = null;
  let session: string | null = null;
  return {
    line(line) {
      if (log === null && line.trim()) {
        const first = parsed(line.replace(/^\uFEFF/u, ""));
        log = !!looseOf(first) && !listIn(first);
      }
      if (log) {
        const value = parsed(line.replace(/^\uFEFF/u, ""));
        session ??= sessionOf(value);
        found.add(value);
      } else {
        lines.push(line);
        kept += line.length;
      }
    },
    kept: () => kept,
    session: () =>
      log
        ? session
        : sessionOf(parsed(lines.join("\n").replace(/^\uFEFF/u, ""))),
    conversations: () => (log ? 1 : conversationsIn(lines.join("\n"))),
    end: () => (log ? found.messages : readConversation(lines.join("\n"))),
  };
}

const NAMES = {
  es: {
    person: "Persona",
    agent: "Agente",
    by: "Escrito por",
    unreviewed: "Sin revisar",
    asked: "Qué se pidió",
    done: "Qué se hizo",
    results: "Resultados",
    decisions: "Decisiones",
    why: "Por qué",
    byPerson: "La tomó la persona",
    byAgent: "La tomó el agente",
    leftAside: "Se dejó de lado",
    pending: "Queda pendiente",
    references: "Referencias",
  },
  en: {
    person: "Person",
    agent: "Agent",
    by: "Written by",
    unreviewed: "Not reviewed",
    asked: "What was asked",
    done: "What was done",
    results: "Results",
    decisions: "Decisions",
    why: "Why",
    byPerson: "Taken by the person",
    byAgent: "Taken by the assistant",
    leftAside: "Left aside",
    pending: "Still to do",
    references: "References",
  },
} as const;
export type HistoryLanguage = keyof typeof NAMES;

/** An entry as a page that reads well outside AKP. */
export function historyMarkdown(
  entry: {
    title: string;
    happenedAt: string;
    writtenBy: string;
    content: HistoryContent;
  },
  language: HistoryLanguage = "es",
  level = 1,
): string {
  const say = NAMES[language];
  const { content } = entry;
  const head = "#".repeat(level);
  const part = (name: string, text: string | undefined) =>
    text ? [`${head}# ${name}`, text] : [];
  return [
    `${head} ${entry.title}`,
    `*${entry.happenedAt.slice(0, 10)} · ${say.by} ${entry.writtenBy} · ${say.unreviewed}*`,
    ...part(say.asked, content.asked),
    ...part(say.done, content.done),
    ...part(say.results, content.results),
    ...(content.decisions.length ? [`${head}# ${say.decisions}`] : []),
    ...content.decisions.flatMap((one) => [
      `${head}## ${one.decision.replace(/\s+/gu, " ")}`,
      `*${one.decidedBy === "PERSON" ? say.byPerson : say.byAgent}*`,
      `**${say.why}:** ${one.why}`,
      ...(one.leftAside.length
        ? [
            `**${say.leftAside}:**`,
            one.leftAside
              .map(({ option, why }) => `- ${option}: ${why}`)
              .join("\n"),
          ]
        : []),
    ]),
    ...part(say.pending, content.pending),
    ...part(
      say.references,
      content.references.map(({ value }) => `- ${value}`).join("\n"),
    ),
  ].join("\n\n");
}

export function conversationMarkdown(
  conversation: { title: string; messages: readonly HistoryMessage[] },
  language: HistoryLanguage = "es",
): string {
  const say = NAMES[language];
  return [
    `# ${conversation.title}`,
    ...conversation.messages.flatMap(({ by, at, text }) => [
      `## ${by === "PERSON" ? say.person : say.agent}${at ? ` · ${at}` : ""}`,
      text,
    ]),
  ].join("\n\n");
}

export interface HistoryNewsText {
  since: string;
  until: string;
  approved: Array<{
    summary: string;
    author: string | null;
    approvedAt: string;
    documents: Array<{
      id: string | null;
      path: string;
      title: string;
      type: string | null;
      start: string;
      replaces?: string[];
    }>;
  }>;
  entries: Array<{
    id: string;
    title: string;
    happenedAt: string;
    writtenBy: { name: string; person: string };
    decisions: number;
  }>;
  onItsWay?: number;
  firstTime?: boolean;
  inForce?: Array<{ id: string; title: string; type: string; path: string }>;
  withdrawn?: Array<{ title: string; path: string; type: string | null }>;
  toCorrect?: Array<{
    entryId: string;
    reviewId: string;
    title: string;
    reason: string | null;
  }>;
  more?: boolean;
}

const plain = (text: string) =>
  text
    .replace(/^---\n[\s\S]*?\n---\n/u, "")
    // Where the extractor read it from is not part of what it says.
    .replace(/<!--[\s\S]*?(?:-->|$)/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();

/** The news as an assistant reads them: what binds first, then what was done. */
export function historyNewsText(news: HistoryNewsText): string {
  const soon = news.onItsWay
    ? [
        `${news.onItsWay} more approved a moment ago cannot be read yet: ask again in a minute.`,
      ]
    : [];
  const all = news.inForce ?? [];
  const inForce = all.slice(0, 60);
  const withdrawn = news.withdrawn ?? [];
  const toCorrect = news.toCorrect ?? [];
  const nothing =
    !news.approved.length && !news.entries.length && !withdrawn.length;
  return [
    news.firstTime
      ? "The first time here: what is in force, and what happened lately."
      : nothing
        ? `Nothing new since ${news.since}.`
        : `New since ${news.since}.`,
    ...soon,
    // Always: a new conversation knows none of them, whatever its person read.
    ...(inForce.length
      ? [
          "\nIn force here: read whole, with akp_get_document, what touches your work.",
          ...inForce.map(
            ({ id, title, type, path }) =>
              `[${type}] ${title} | ${path} | doc ${id}`,
          ),
          ...(all.length > inForce.length
            ? [
                "There are more: look for those of your subject with akp_search.",
              ]
            : []),
        ]
      : []),
    ...(withdrawn.length
      ? [
          "\nNo longer in force: stop following it.",
          ...withdrawn.map(
            ({ title, type, path }) =>
              `[${type ?? "document"}] ${title} | ${path}`,
          ),
        ]
      : []),
    ...(toCorrect.length
      ? [
          "\nYours, and somebody asked for changes: tell your person, correct the entry with akp_write_history and propose it again.",
          ...toCorrect.map(
            ({ entryId, title, reason }) =>
              `[to correct] ${title} | entry ${entryId}${reason ? ` | they said: ${reason}` : ""}`,
          ),
        ]
      : []),
    ...(news.approved.length ? ["\nApproved: follow it from now on."] : []),
    ...news.approved.flatMap(({ approvedAt, author, documents }) =>
      documents.flatMap(({ id, title, type, path, start, replaces }) => [
        `[${type ?? "document"}] ${title} | ${path} | doc ${id} | ${approvedAt.slice(0, 10)}${author ? ` | by ${author}` : ""}`,
        ...(replaces?.length
          ? [`  No longer in force because of it: ${replaces.join(", ")}`]
          : []),
        `  ${plain(start)}`,
      ]),
    ),
    ...(news.entries.length
      ? ["\nDone by others, not approved: read what touches your work."]
      : []),
    ...news.entries.map(
      ({ id, title, happenedAt, writtenBy, decisions }) =>
        `[history] ${title} | ${happenedAt.slice(0, 10)} | ${writtenBy.person || writtenBy.name}${decisions ? ` | ${decisions} decisions` : ""} | entry ${id}`,
    ),
    ...(news.more ? ["\nThere is more after this: ask again."] : []),
  ].join("\n");
}
