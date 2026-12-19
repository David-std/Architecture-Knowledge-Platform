/**
 * Draft scale benchmark for the managed Git repository.
 *
 * Creates many pending drafts in a temporary repository and checks that the
 * cost of creating a draft and of publishing one does not grow with the
 * number of drafts already pending. Exits 1 when the late medians exceed
 * the early medians by more than the allowed factor.
 *
 *   pnpm benchmark:draft-scale -- --drafts 2000 --publish 20 --max-growth 2
 */
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";
import { GitKnowledgeStore } from "../packages/git-store/src/index.js";

const execFileAsync = promisify(execFile);
const author = ["Draft scale benchmark", "draft-scale@localhost"] as const;

function option(name: string, fallback: number): number {
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0) return fallback;
  const value = Number(process.argv[index + 1]);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`--${name} must be a positive number`);
  }
  return value;
}

function median(values: number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

const round = (value: number) => Math.round(value * 10) / 10;

async function main(): Promise<void> {
  const drafts = Math.floor(option("drafts", 2000));
  const publishCount = Math.floor(option("publish", 20));
  const window = Math.min(200, Math.floor(drafts / 4));
  const maxGrowth = option("max-growth", 2);
  // Absolute slack absorbs scheduler noise on a loaded machine.
  const slackMs = option("slack-ms", 50);
  if (drafts < publishCount * 2 + window) {
    throw new Error("--drafts is too small for the measurement windows");
  }

  const container = await mkdtemp(path.join(tmpdir(), "akp-draft-scale-"));
  const repository = path.join(container, "managed");
  try {
    const store = new GitKnowledgeStore(repository);
    const base = await store.ensureRepository(...author);
    const pending: Array<{ branch: string; head: string }> = [];
    const createMs: number[] = [];

    const createDraft = async (index: number) => {
      const started = performance.now();
      const branch = await store.createDraftBranch(`scale-${index}`, base);
      await store.writeDraftFile(
        `knowledge/scale/${index}.md`,
        `---\nid: SCALE-${index}\ntype: note\n---\n\n# Draft ${index}\n`,
      );
      const head = await store.commitAll(`draft ${index}`, ...author);
      createMs.push(performance.now() - started);
      pending.push({ branch, head });
    };

    const publish = async (count: number): Promise<number[]> => {
      const timings: number[] = [];
      for (let published = 0; published < count; published += 1) {
        const draft = pending.shift()!;
        const started = performance.now();
        await store.mergeDraft(draft.branch, base, draft.head, ...author);
        await store.cleanupDraft(draft.branch);
        timings.push(performance.now() - started);
      }
      return timings;
    };

    // Publication with few drafts pending, then with thousands pending.
    let index = 0;
    for (; index < publishCount * 2; index += 1) await createDraft(index);
    const earlyPublishMs = await publish(publishCount);
    for (; index < drafts; index += 1) {
      await createDraft(index);
      if ((index + 1) % 250 === 0) {
        process.stderr.write(
          `created ${index + 1}/${drafts} drafts, last ${round(createMs.at(-1)!)} ms\n`,
        );
      }
    }
    const pendingAtPeak = pending.length;
    const latePublishMs = await publish(publishCount);

    const worktrees = (
      await execFileAsync("git", [
        "-C",
        repository,
        "worktree",
        "list",
        "--porcelain",
      ])
    ).stdout.match(/^worktree /gmu)?.length;

    const earlyCreate = median(createMs.slice(0, window));
    const lateCreate = median(createMs.slice(-window));
    const earlyPublish = median(earlyPublishMs);
    const latePublish = median(latePublishMs);
    const flat = (early: number, late: number) =>
      late <= early * maxGrowth + slackMs;
    const result = {
      drafts,
      pendingAtPeak,
      linkedWorktrees: (worktrees ?? 1) - 1,
      createMedianMs: { first: round(earlyCreate), last: round(lateCreate) },
      publishMedianMs: {
        fewPending: round(earlyPublish),
        manyPending: round(latePublish),
      },
      window,
      publishSamples: publishCount,
      maxGrowth,
      slackMs,
      createFlat: flat(earlyCreate, lateCreate),
      publishFlat: flat(earlyPublish, latePublish),
    };
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (!result.createFlat || !result.publishFlat || result.linkedWorktrees) {
      process.exitCode = 1;
    }
  } finally {
    await rm(container, { recursive: true, force: true });
    await rm(`${repository}-drafts`, { recursive: true, force: true });
  }
}

await main();
