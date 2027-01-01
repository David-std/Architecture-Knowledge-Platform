import { execFileSync } from "node:child_process";
import {
  createReadStream,
  readdirSync,
  realpathSync,
  statSync,
  type Dirent,
} from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { conversationReader, type HistoryMessage } from "@akp/contracts";

/**
 * The conversations that the assistants of this computer keep of a
 * repository. No client is named: each keeps its own as logs, in a hidden
 * folder of the person, and says in the first lines where it was working.
 */

const KEEPS = /projects|sessions|chats|conversations|history/iu;
const DEEPEST = 7;
const MOST_FOLDERS = 20_000;
/** Where it was working is said when it starts. */
const FIRST_LINES = 60;

export interface KeptConversation {
  file: string;
  changedAt: Date;
  bytes: number;
}

function logsIn(home: string): KeptConversation[] {
  const found: KeptConversation[] = [];
  let looked = 0;
  const look = (folder: string, depth: number, keeps: boolean): void => {
    if ((looked += 1) > MOST_FOLDERS) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      // What the helpers of an assistant say among them.
      if (/^sub-?agents?$/iu.test(entry.name)) continue;
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        const here = keeps || KEEPS.test(entry.name);
        // Two folders down at most until one that keeps conversations.
        if (depth < (here ? DEEPEST : 2) && entry.name !== "node_modules")
          look(full, depth + 1, here);
      } else if (keeps && entry.isFile() && entry.name.endsWith(".jsonl"))
        try {
          const { mtime, size } = statSync(full);
          found.push({ file: full, changedAt: mtime, bytes: size });
        } catch {
          // It went away while looking.
        }
    }
  };
  for (const entry of readdirSync(home, { withFileTypes: true }))
    if (entry.isDirectory() && entry.name.startsWith("."))
      look(path.join(home, entry.name), 1, false);
  return found.sort(
    (left, right) => right.changedAt.getTime() - left.changedAt.getTime(),
  );
}

/** The same for every worktree of a repository. */
function repositoryOf(folder: string): string | null {
  try {
    const kept = execFileSync(
      "git",
      ["-C", folder, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      },
    ).trim();
    return realpathSync(kept);
  } catch {
    return null;
  }
}

/** Null for what a helper of an assistant said with it. */
async function workedIn(file: string): Promise<string | null> {
  const stream = createReadStream(file);
  let read = 0;
  try {
    for await (const line of createInterface({ input: stream })) {
      if ((read += 1) > FIRST_LINES) break;
      // A line may be huge, and only a short one says it plainly.
      if (/"parent_(?:thread|session)_id"\s*:\s*"/u.test(line)) return null;
      const said = /"cwd"\s*:\s*("(?:[^"\\]|\\.)*")/u.exec(line);
      if (said) return JSON.parse(said[1]!) as string;
    }
  } catch {
    // Not readable: it is nobody's.
  } finally {
    stream.destroy();
  }
  return null;
}

/** Those of a repository, the one in use now first. */
export async function conversationsOf(
  folder: string,
  home: string,
  limit = 200,
): Promise<KeptConversation[]> {
  const wanted = repositoryOf(folder);
  if (!wanted) return [];
  const known = new Map<string, string | null>();
  const found: KeptConversation[] = [];
  for (const one of logsIn(home)) {
    const cwd = await workedIn(one.file);
    if (!cwd) continue;
    if (!known.has(cwd)) known.set(cwd, repositoryOf(cwd));
    if (known.get(cwd) === wanted) found.push(one);
    if (found.length === limit) break;
  }
  return found;
}

/** What was said in a file. The rest of it stays on this computer. */
export async function saidIn(
  file: string,
): Promise<{ messages: HistoryMessage[]; session: string | null }> {
  const reader = conversationReader();
  for await (const line of createInterface({
    input: createReadStream(file),
    crlfDelay: Infinity,
  }))
    reader.line(line);
  return { messages: reader.end(), session: reader.session() };
}

/** The first thing the person asked for, as a title. */
export function titleOf(messages: readonly HistoryMessage[]): string {
  const first = messages.find(({ by }) => by === "PERSON") ?? messages[0]!;
  const line = first.text
    .split("\n")
    .find((one) => one.trim())!
    .trim();
  return line.length > 90 ? `${line.slice(0, 89)}…` : line;
}
