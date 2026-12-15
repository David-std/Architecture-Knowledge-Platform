/**
 * Score the query router against a labelled question set.
 *
 * Reports, per question class and per capability profile: routing accuracy,
 * the intents chosen, the channels each class gets, a planned-cost proxy
 * (channels + graph hops + one for a community strategy) and how many plans
 * drop a channel the set declares as required. It runs the planner only; no
 * database or model is needed.
 *
 *   tsx scripts/query-routing-evaluation.ts \
 *     [--pack evals/generic/query-routing/development.json] [--out FILE.json]
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  planQuery,
  type QueryPlannerCapabilities,
  type RetrievalChannel,
} from "../packages/retrieval/src/query-planner.js";

const ROOT = path.resolve(import.meta.dirname, "..");

interface RoutingPack {
  classes: Record<string, { acceptedIntents: string[] }>;
  requiredChannels: RetrievalChannel[];
  questions: {
    id: string;
    class: string;
    language: string;
    question: string;
  }[];
}

const PROFILES: Record<string, Partial<QueryPlannerCapabilities>> = {
  // What the raw-file pack and a vector-indexed knowledge base offer.
  vector: { vectorAvailable: true },
  // Every optional channel available.
  full: {
    vectorAvailable: true,
    graphConsistent: true,
    communityAvailable: true,
    rawAllowed: true,
    codeAdapterAvailable: true,
    contextPackAvailable: true,
  },
};

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index < 0 ? undefined : process.argv[index + 1];
}

export function scoreRouting(pack: RoutingPack) {
  const profiles = Object.entries(PROFILES).map(([profile, capabilities]) => {
    const rows = pack.questions.map((question) => {
      const plan = planQuery(question.question, { capabilities });
      const accepted = pack.classes[question.class]?.acceptedIntents ?? [];
      const required = pack.requiredChannels.filter(
        (channel) => channel !== "vector" || capabilities.vectorAvailable,
      );
      return {
        id: question.id,
        class: question.class,
        language: question.language,
        intent: plan.intent,
        correct: accepted.includes(plan.intent),
        multiHop: plan.shape.multiHop,
        channels: plan.channels,
        strategy: plan.strategy,
        cost:
          plan.channels.length +
          plan.maxGraphHops +
          (plan.strategy === "LOCAL" ? 0 : 1),
        missingRequired: required.filter(
          (channel) => !plan.channels.includes(channel),
        ),
      };
    });
    const classes = Object.keys(pack.classes).map((name) => {
      const items = rows.filter((row) => row.class === name);
      const count = (values: string[]) =>
        Object.fromEntries(
          [...new Set(values)]
            .sort()
            .map((value) => [
              value,
              values.filter((item) => item === value).length,
            ]),
        );
      return {
        class: name,
        questions: items.length,
        correct: items.filter((row) => row.correct).length,
        intents: count(items.map((row) => row.intent)),
        channelSets: count(items.map((row) => row.channels.join("+"))),
        meanCost:
          Math.round(
            (items.reduce((sum, row) => sum + row.cost, 0) / items.length) *
              100,
          ) / 100,
        plansMissingRequired: items.filter(
          (row) => row.missingRequired.length > 0,
        ).length,
      };
    });
    return {
      profile,
      capabilities,
      accuracy: `${rows.filter((row) => row.correct).length}/${rows.length}`,
      plansMissingRequired: rows.filter((row) => row.missingRequired.length)
        .length,
      classes,
      misrouted: rows
        .filter((row) => !row.correct)
        .map((row) => ({
          id: row.id,
          class: row.class,
          intent: row.intent,
          missingRequired: row.missingRequired,
        })),
    };
  });
  return { profiles };
}

if (process.argv[1] && import.meta.filename === path.resolve(process.argv[1])) {
  const packPath = path.resolve(
    ROOT,
    option("pack") ?? "evals/generic/query-routing/development.json",
  );
  const report = scoreRouting(
    JSON.parse(readFileSync(packPath, "utf8")) as RoutingPack,
  );
  const out = option("out");
  if (out) writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  for (const profile of report.profiles) {
    console.log(
      `\n## ${profile.profile}: accuracy ${profile.accuracy}, plans missing a required channel ${profile.plansMissingRequired}`,
    );
    console.log(
      "| class | correct | intents | channels | mean cost | missing required |",
    );
    console.log("|---|---|---|---|---|---|");
    for (const item of profile.classes)
      console.log(
        `| ${item.class} | ${item.correct}/${item.questions} | ${Object.entries(
          item.intents,
        )
          .map(([k, v]) => `${k} ${v}`)
          .join(", ")} | ${Object.entries(item.channelSets)
          .map(([k, v]) => `${k} (${v})`)
          .join("; ")} | ${item.meanCost} | ${item.plansMissingRequired} |`,
      );
  }
}
