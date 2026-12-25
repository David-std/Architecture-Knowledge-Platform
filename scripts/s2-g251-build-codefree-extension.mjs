/**
 * Synthetic DEV only. Derives 80 answerable code-free EN/ES questions from
 * the immutable G248 40-original corpus. Not independent human gold.
 */
import { createHash } from "node:crypto";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { format } from "prettier";
const sha = (s) => createHash("sha256").update(s).digest("hex");
const root = path.resolve(import.meta.dirname, "../evals/fixtures");
const originalBytes = await readFile(
  path.join(root, "s2-g248-200-development/cohort.json"),
);
const source = JSON.parse(originalBytes.toString("utf8"));
if (source.corpusSourceCount !== 40 || source.caseCount !== 200)
  throw Error("G251_FROZEN_SOURCE_COHORT_CHANGED");
const months = {
  March: "marzo",
  April: "abril",
  May: "mayo",
  June: "junio",
  July: "julio",
};
const cases = [];
for (const doc of source.documents) {
  const [day, month, year] = doc.date.split(" ");
  if (
    !months[month] ||
    !doc.body.includes(doc.date) ||
    !doc.body.includes(doc.actor)
  )
    throw Error("G251_DATE_OR_ORIGINAL_NOT_VERIFIABLE");
  for (const lang of ["en", "es"]) {
    const query =
      lang === "en"
        ? "Which person " +
          doc.verb +
          " the " +
          doc.noun +
          " on " +
          doc.date +
          "?"
        : "¿Qué persona " +
          doc.esVerb +
          " " +
          doc.esNoun +
          " el " +
          Number(day) +
          " de " +
          months[month] +
          " de " +
          year +
          "?";
    const question = {
      id: "G251-Q" + String(cases.length + 1).padStart(3, "0"),
      sourceId: doc.id,
      vault: doc.vault,
      family: doc.family,
      language: lang,
      questionSha256: sha(query),
      query,
      expectedSourceIds: [doc.id],
      expectedActors: [doc.actor],
      answerability: "SUPPORTED",
      stratum: lang === "en" ? "EN_CODE_FREE_DATE" : "ES_CODE_FREE_DATE",
    };
    if (query.includes(doc.code))
      throw Error("G251_UNEXPECTED_EXACT_IDENTIFIER");
    cases.push(question);
  }
}
if (cases.length !== 80 || new Set(cases.map((q) => q.query)).size !== 80)
  throw Error("G251_BAD_CASE_COUNT_OR_DUPLICATES");
const cohort = {
  schema: "akp.s2.g251.codefree-semantic-extension.dev.v1",
  sourceCohortSha256: sha(originalBytes),
  caseCount: 80,
  sourceCount: 40,
  goldProvenance: "synthetic-author-provisional",
  externalReview: false,
  independentGold: false,
  productionAdmission: false,
  cases,
};
const out = path.join(root, "s2-g251-codefree-development");
await mkdir(out, { recursive: true });
const bytes = await format(JSON.stringify(cohort, null, 2) + "\n", {
  parser: "json",
});
const digest = sha(bytes);
if (process.argv[2] === "--verify") {
  if ((await readFile(path.join(out, "questions.json"), "utf8")) !== bytes)
    throw Error("G251_CODE_FREE_CONTENT_DRIFT");
  const saved = JSON.parse(
    await readFile(path.join(out, "manifest.json"), "utf8"),
  );
  if (saved.sha256 !== digest) throw Error("G251_CODE_FREE_HASH_DRIFT");
} else if (process.argv.length === 2) {
  await writeFile(path.join(out, "questions.json"), bytes, { flag: "wx" });
  await writeFile(
    path.join(out, "manifest.json"),
    await format(
      JSON.stringify(
        {
          schema: "akp.s2.g251.codefree-manifest.dev.v1",
          sha256: digest,
          questionCount: 80,
          sourceCount: 40,
          sourceCohortSha256: cohort.sourceCohortSha256,
          independentGold: false,
        },
        null,
        2,
      ) + "\n",
      { parser: "json" },
    ),
    { flag: "wx" },
  );
} else throw Error("G251_UNSUPPORTED_ARGUMENT");
console.log(
  JSON.stringify({ sha256: digest, questions: 80, english: 40, spanish: 40 }),
);
