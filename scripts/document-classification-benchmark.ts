/**
 * Compares document-kind classifier options on a generic fixture set
 * (evals/generic/document-classification): a deterministic profile-overlap
 * baseline, nearest kind by multilingual E5 embedding, and model-backed
 * classifiers through the runtime prompt, schema and parser.
 *
 *   tsx scripts/document-classification-benchmark.ts baselines <outDir>
 *   tsx scripts/document-classification-benchmark.ts prompts <outDir>
 *   tsx scripts/document-classification-benchmark.ts score <outDir> <arm> <answers.jsonl>
 *
 * Options (any mode): `--profile <profile.json>` classifies against another
 * KnowledgeProfile's kinds instead of the software-delivery profile, and
 * `--fixtures <fixtures.json>` reads another fixture set. With `--profile`,
 * condition A drops the profile's kind descriptions and condition B uses
 * them as written (team-descriptions.json applies only to the default
 * profile).
 *
 * `prompts` writes the exact system prompt, user message and JSON schema the
 * worker sends for every document, so any model (local, hosted or a labelled
 * stand-in) can answer them; `score` parses those answers with the runtime
 * parser, which also verifies each label's evidence passage against the text.
 * A fixture's `kinds` list its primary kind first; `score` reports "primary
 * correct" (the predicted primary equals the gold primary) and "exact set"
 * (the selected kinds equal the gold kinds) separately, by the rules in
 * document-classification-scoring.mjs.
 * The non-model arms pick their "none fits" threshold on the DEV split only;
 * every metric is reported on HOLDOUT.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import {
  KnowledgeProfileV1,
  SOFTWARE_DELIVERY_KNOWLEDGE_PROFILE_V1,
} from "../packages/contracts/src/knowledge-profile.js";
import { LocalSemanticEmbeddingAdapter } from "../packages/retrieval/src/index.js";
import {
  CLASSIFICATION_PROMPT_VERSION,
  classificationSchema,
  classificationSystemPrompt,
  classificationTaxonomy,
  classificationUserMessage,
  parseClassification,
  type TaxonomyKind,
} from "../apps/worker/src/source-classification.js";
import {
  isExactSet,
  isPrimaryCorrect,
  primaryKind,
} from "./document-classification-scoring.mjs";

interface Fixture {
  id: string;
  split: "DEV" | "HOLDOUT";
  lang: "en" | "es";
  kinds: string[];
  title: string;
  text: string;
}

interface Prediction {
  id: string;
  selected: string[];
  labels: Array<{
    kind: string;
    score: number;
    evidence?: { quote: string; start: number; end: number } | null;
  }>;
  ms?: number;
}

const FIXTURE_DIR = path.resolve("evals/generic/document-classification");

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  if (!value) throw new Error(`${name} needs a path`);
  process.argv.splice(index, 2);
  return value;
}
const PROFILE_PATH = option("--profile");
const FIXTURES_PATH = option("--fixtures");
const PROFILE = PROFILE_PATH
  ? KnowledgeProfileV1.parse(JSON.parse(await readFile(PROFILE_PATH, "utf8")))
  : SOFTWARE_DELIVERY_KNOWLEDGE_PROFILE_V1;
/** Condition A: the profile's kinds without any team description. */
const KINDS_WITHOUT_DESCRIPTIONS = classificationTaxonomy({
  ...PROFILE,
  knowledgeKinds: Object.fromEntries(
    Object.entries(PROFILE.knowledgeKinds).map(([kind, definition]) => {
      const { description: _description, ...rest } = definition;
      return [kind, rest];
    }),
  ),
});

async function loadFixtures(): Promise<Fixture[]> {
  // A JSON array, not JSON Lines: `.jsonl` under evals/generic is read as
  // retrieval cases.
  return JSON.parse(
    await readFile(
      FIXTURES_PATH ?? path.join(FIXTURE_DIR, "fixtures.json"),
      "utf8",
    ),
  ) as Fixture[];
}

/** Condition B: the profile's kinds with the team's one-line descriptions. */
async function describedTaxonomy(): Promise<TaxonomyKind[]> {
  if (PROFILE_PATH) return classificationTaxonomy(PROFILE);
  const descriptions = JSON.parse(
    await readFile(path.join(FIXTURE_DIR, "team-descriptions.json"), "utf8"),
  ) as Record<string, string>;
  return KINDS_WITHOUT_DESCRIPTIONS.map((item) => ({
    kind: item.kind,
    description: descriptions[item.kind] ?? item.description,
  }));
}

function tokens(value: string): string[] {
  return (
    value
      .normalize("NFKD")
      .replace(/\p{M}+/gu, "")
      .toLowerCase()
      .match(/[\p{L}\p{N}]{4,}/gu) ?? []
  );
}

/** Share of a kind's name and description terms found in the document. */
function overlapScores(taxonomy: TaxonomyKind[], fixture: Fixture) {
  const document = new Set(tokens(`${fixture.title} ${fixture.text}`));
  return taxonomy.map((item) => {
    const terms = [
      ...new Set(
        tokens(`${item.kind.replace(/-/gu, " ")} ${item.description}`),
      ),
    ];
    const hits = terms.filter((term) => document.has(term)).length;
    return { kind: item.kind, score: terms.length ? hits / terms.length : 0 };
  });
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  for (let index = 0; index < a.length; index += 1)
    dot += a[index]! * b[index]!;
  return dot;
}

function thresholded(
  id: string,
  scores: Array<{ kind: string; score: number }>,
  threshold: number,
  ms: number,
): Prediction {
  const labels = [...scores].sort((a, b) => b.score - a.score);
  const top = labels[0]!;
  return {
    id,
    selected: top.score >= threshold ? [top.kind] : [],
    labels: labels.slice(0, 3),
    ms,
  };
}

/** The DEV threshold that maximizes DEV correctness (ties: the lowest). */
function calibrate(
  fixtures: Fixture[],
  scores: Map<string, Array<{ kind: string; score: number }>>,
): number {
  const dev = fixtures.filter((fixture) => fixture.split === "DEV");
  const candidates = [
    ...new Set(
      dev.flatMap((fixture) => scores.get(fixture.id)!.map((s) => s.score)),
    ),
  ].sort((a, b) => a - b);
  let best = { threshold: candidates[0] ?? 0, correct: -1 };
  for (const threshold of candidates) {
    const correct = dev.filter((fixture) =>
      isPrimaryCorrect(
        fixture,
        thresholded(fixture.id, scores.get(fixture.id)!, threshold, 0),
      ),
    ).length;
    if (correct > best.correct) best = { threshold, correct };
  }
  return best.threshold;
}

function score(fixtures: Fixture[], predictions: Prediction[]) {
  const byId = new Map(
    predictions.map((prediction) => [prediction.id, prediction]),
  );
  const holdout = fixtures.filter((fixture) => fixture.split === "HOLDOUT");
  const kinds = KINDS_WITHOUT_DESCRIPTIONS.map((item) => item.kind);
  const perClass: Record<string, { tp: number; fp: number; fn: number }> = {};
  for (const kind of kinds) perClass[kind] = { tp: 0, fp: 0, fn: 0 };
  let primaryCorrect = 0;
  let exactSet = 0;
  let falseAbstain = 0;
  let assignedOnNone = 0;
  let missing = 0;
  let selectedLabels = 0;
  let verifiedEvidence = 0;
  const byLanguage: Record<
    string,
    { primaryCorrect: number; exactSet: number; total: number }
  > = {};
  const errors: string[] = [];
  /** Gold kind (or "none") -> top selected kind (or "none") -> documents. */
  const confusion: Record<string, Record<string, number>> = {};
  const adversarial: Record<string, string[]> = {};
  for (const fixture of holdout) {
    const prediction = byId.get(fixture.id);
    const language = (byLanguage[fixture.lang] ??= {
      primaryCorrect: 0,
      exactSet: 0,
      total: 0,
    });
    language.total += 1;
    if (!prediction) {
      missing += 1;
      errors.push(`${fixture.id}: no answer`);
      continue;
    }
    const goldKey = fixture.kinds.join("|") || "none";
    const primary = primaryKind(prediction) ?? "none";
    const row = (confusion[goldKey] ??= {});
    row[primary] = (row[primary] ?? 0) + 1;
    if (fixture.id.startsWith("dc-adv-"))
      adversarial[fixture.id] = prediction.selected;
    const exact = isExactSet(fixture, prediction);
    if (exact) {
      exactSet += 1;
      language.exactSet += 1;
    }
    if (isPrimaryCorrect(fixture, prediction)) {
      primaryCorrect += 1;
      language.primaryCorrect += 1;
    }
    if (!exact)
      errors.push(
        `${fixture.id}: gold [${fixture.kinds.join(",")}] got [${prediction.selected.join(",")}]`,
      );
    if (fixture.kinds.length && !prediction.selected.length) falseAbstain += 1;
    if (!fixture.kinds.length && prediction.selected.length)
      assignedOnNone += 1;
    for (const kind of kinds) {
      const predicted = prediction.selected.includes(kind);
      const gold = fixture.kinds.includes(kind);
      // A document with several accepted kinds counts as recalled when any
      // accepted kind is predicted.
      const recalled =
        gold && prediction.selected.some((s) => fixture.kinds.includes(s));
      if (predicted && gold) perClass[kind]!.tp += 1;
      else if (predicted && !gold) perClass[kind]!.fp += 1;
      else if (gold && !recalled) perClass[kind]!.fn += 1;
    }
    for (const label of prediction.labels)
      if (prediction.selected.includes(label.kind)) {
        selectedLabels += 1;
        if (label.evidence) verifiedEvidence += 1;
      }
  }
  const f1s = kinds.map((kind) => {
    const { tp, fp, fn } = perClass[kind]!;
    const precision = tp + fp ? tp / (tp + fp) : 0;
    const recall = tp + fn ? tp / (tp + fn) : 0;
    return precision + recall
      ? (2 * precision * recall) / (precision + recall)
      : 0;
  });
  const timed = predictions.filter((p) => typeof p.ms === "number");
  return {
    primaryCorrect: `${primaryCorrect}/${holdout.length}`,
    exactSet: `${exactSet}/${holdout.length}`,
    macroF1: Number((f1s.reduce((a, b) => a + b, 0) / f1s.length).toFixed(2)),
    byLanguage: Object.fromEntries(
      Object.entries(byLanguage).map(([key, value]) => [
        key,
        {
          primaryCorrect: `${value.primaryCorrect}/${value.total}`,
          exactSet: `${value.exactSet}/${value.total}`,
        },
      ]),
    ),
    falseAbstain,
    assignedOnNone,
    missing,
    evidenceVerified: `${verifiedEvidence}/${selectedLabels}`,
    adversarial,
    confusion,
    meanMsPerDocument: timed.length
      ? Number((timed.reduce((a, p) => a + p.ms!, 0) / timed.length).toFixed(1))
      : null,
    errors,
  };
}

async function baselines(outDir: string) {
  const fixtures = await loadFixtures();
  const conditions = {
    A: KINDS_WITHOUT_DESCRIPTIONS,
    B: await describedTaxonomy(),
  };
  const report: Record<string, unknown> = {};
  for (const [condition, taxonomy] of Object.entries(conditions)) {
    const overlap = new Map<string, Array<{ kind: string; score: number }>>();
    const overlapMs = new Map<string, number>();
    for (const fixture of fixtures) {
      const started = performance.now();
      overlap.set(fixture.id, overlapScores(taxonomy, fixture));
      overlapMs.set(fixture.id, performance.now() - started);
    }
    const overlapThreshold = calibrate(fixtures, overlap);
    report[`deterministic-${condition}`] = {
      threshold: overlapThreshold,
      ...score(
        fixtures,
        fixtures.map((fixture) =>
          thresholded(
            fixture.id,
            overlap.get(fixture.id)!,
            overlapThreshold,
            overlapMs.get(fixture.id)!,
          ),
        ),
      ),
    };

    const adapter = new LocalSemanticEmbeddingAdapter({
      cacheDir: process.env.AKP_MODEL_CACHE_DIR,
      localFilesOnly: process.env.AKP_LOCAL_FILES_ONLY === "1",
    });
    const kindVectors = await adapter.embedQueries(
      taxonomy.map(
        (item) => `${item.kind.replace(/-/gu, " ")}: ${item.description}`,
      ),
    );
    const nearest = new Map<string, Array<{ kind: string; score: number }>>();
    const nearestMs = new Map<string, number>();
    for (const fixture of fixtures) {
      const started = performance.now();
      const [vector] = await adapter.embedPassages([
        `${fixture.title}\n${fixture.text}`,
      ]);
      nearest.set(
        fixture.id,
        taxonomy.map((item, index) => ({
          kind: item.kind,
          score: cosine(vector!, kindVectors[index]!),
        })),
      );
      nearestMs.set(fixture.id, performance.now() - started);
    }
    const nearestThreshold = calibrate(fixtures, nearest);
    report[`e5-nearest-${condition}`] = {
      threshold: Number(nearestThreshold.toFixed(4)),
      ...score(
        fixtures,
        fixtures.map((fixture) =>
          thresholded(
            fixture.id,
            nearest.get(fixture.id)!,
            nearestThreshold,
            nearestMs.get(fixture.id)!,
          ),
        ),
      ),
    };
  }
  await mkdir(outDir, { recursive: true });
  await writeFile(
    path.join(outDir, "baselines.json"),
    `${JSON.stringify(report, null, 1)}\n`,
  );
  console.log(JSON.stringify(report, null, 1));
}

async function prompts(outDir: string) {
  const fixtures = await loadFixtures();
  const taxonomy = await describedTaxonomy();
  await mkdir(outDir, { recursive: true });
  const lines = fixtures
    .filter((fixture) => fixture.split === "HOLDOUT")
    .map((fixture) =>
      JSON.stringify({
        id: fixture.id,
        promptVersion: CLASSIFICATION_PROMPT_VERSION,
        system: classificationSystemPrompt(taxonomy),
        user: classificationUserMessage(fixture.title, fixture.text),
        schema: classificationSchema(taxonomy),
      }),
    );
  await writeFile(path.join(outDir, "prompts.jsonl"), `${lines.join("\n")}\n`);
  console.log(`${lines.length} prompts, ${CLASSIFICATION_PROMPT_VERSION}`);
}

async function scoreAnswers(outDir: string, arm: string, answersPath: string) {
  const fixtures = await loadFixtures();
  const taxonomy = await describedTaxonomy();
  const byId = new Map(fixtures.map((fixture) => [fixture.id, fixture]));
  const predictions: Prediction[] = [];
  let invalid = 0;
  for (const line of (await readFile(answersPath, "utf8")).split("\n")) {
    if (!line.trim()) continue;
    const answer = JSON.parse(line) as { id: string; ms?: number };
    const fixture = byId.get(answer.id);
    if (!fixture) continue;
    try {
      const result = parseClassification(
        answer,
        taxonomy,
        // The worker locates evidence in the text it sent: the document body.
        fixture.text,
      );
      predictions.push({
        id: answer.id,
        selected: result.selected,
        labels: result.labels,
        ...(typeof answer.ms === "number" ? { ms: answer.ms } : {}),
      });
    } catch {
      invalid += 1;
    }
  }
  const report = {
    arm,
    promptVersion: CLASSIFICATION_PROMPT_VERSION,
    invalid,
    ...score(fixtures, predictions),
  };
  await mkdir(outDir, { recursive: true });
  await writeFile(
    path.join(outDir, `score-${arm}.json`),
    `${JSON.stringify(report, null, 1)}\n`,
  );
  console.log(JSON.stringify(report, null, 1));
}

const [mode, outDir, arm, answers] = process.argv.slice(2);
if (!outDir)
  throw new Error(
    "usage: <baselines|prompts|score> <outDir> [arm answers.jsonl]",
  );
if (mode === "baselines") await baselines(outDir);
else if (mode === "prompts") await prompts(outDir);
else if (mode === "score" && arm && answers)
  await scoreAnswers(outDir, arm, answers);
else
  throw new Error(
    "usage: <baselines|prompts|score> <outDir> [arm answers.jsonl]",
  );
