/**
 * Reproducible G248 synthetic DEV diagnostic (NOT an independent holdout).
 * Creates 40 independent original documents, 200 structured questions,
 * 10 domain families, two vaults, 120 positive / 80 negative questions.
 * This does not train a model, authorize a source or admit an answer.
 */
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { format as formatWithPrettier } from "prettier";
const sha = (s) => createHash("sha256").update(s).digest("hex");
const families = [
  [
    "equipment-calibration",
    "calibrated",
    "calibrate",
    "calibró",
    "calibration certificate",
    "certificado de calibración",
    "EC",
  ],
  [
    "safety-governance",
    "approved",
    "approve",
    "aprobó",
    "safety permit",
    "permiso de seguridad",
    "SP",
  ],
  [
    "network-operations",
    "closed",
    "close",
    "cerró",
    "router maintenance ticket",
    "ticket de mantenimiento del router",
    "NT",
  ],
  [
    "logistics",
    "verified",
    "verify",
    "verificó",
    "shipment manifest",
    "manifiesto de envío",
    "LM",
  ],
  [
    "procurement",
    "signed",
    "sign",
    "firmó",
    "supplier agreement",
    "contrato de proveedor",
    "PA",
  ],
  [
    "power-monitoring",
    "reviewed",
    "review",
    "revisó",
    "sensor report",
    "informe del sensor",
    "SR",
  ],
  [
    "software-release",
    "validated",
    "validate",
    "validó",
    "deployment checklist",
    "lista de despliegue",
    "DC",
  ],
  [
    "training-records",
    "scheduled",
    "schedule",
    "programó",
    "training session",
    "sesión de capacitación",
    "TR",
  ],
  [
    "information-archives",
    "archived",
    "archive",
    "archivó",
    "archive dossier",
    "expediente del archivo",
    "AD",
  ],
  [
    "facility-inspection",
    "inspected",
    "inspect",
    "inspeccionó",
    "facility inspection record",
    "acta de inspección",
    "FI",
  ],
];
const first = [
  "Elian",
  "Mina",
  "Corin",
  "Vera",
  "Dara",
  "Soren",
  "Ilya",
  "Adela",
  "Neven",
  "Saira",
  "Rina",
  "Kellan",
  "Orla",
  "Teo",
  "Maren",
  "Yara",
  "Liora",
  "Ansel",
  "Sana",
  "Tobin",
  "Nora",
  "Jalen",
  "Ina",
  "Basil",
  "Leta",
  "Miro",
  "Amara",
  "Evan",
  "Tara",
  "Eren",
  "Nina",
  "Oren",
  "Raya",
  "Ezra",
  "Mila",
  "Cyrus",
  "Lea",
  "Ivo",
  "Petra",
  "Noel",
];
const last = [
  "Ashby",
  "Brenner",
  "Cato",
  "Dorian",
  "Elwood",
  "Farah",
  "Galen",
  "Hawke",
  "Isler",
  "Jensen",
  "Keller",
  "Lennox",
  "Merton",
  "Novak",
  "Orin",
  "Pax",
];
const places = [
  "Atrium West",
  "Depot North",
  "Studio Delta",
  "Annex East",
  "Relay South",
  "Dock Central",
];
const docs = [];
for (let familyIndex = 0; familyIndex < families.length; familyIndex++) {
  const [family, verb, base, esVerb, noun, esNoun, prefix] =
    families[familyIndex];
  for (let j = 0; j < 4; j++) {
    const n = familyIndex * 4 + j;
    const actor = first[n] + " " + last[(n * 7 + 3) % last.length];
    const code = prefix + "-" + (118 + familyIndex * 61 + j * 13);
    const date =
      String(4 + j + (familyIndex % 5)).padStart(2, "0") +
      " " +
      ["March", "April", "May", "June", "July"][familyIndex % 5] +
      " 2026";
    const body =
      actor +
      " " +
      verb +
      " " +
      noun +
      " " +
      code +
      " on " +
      date +
      ". " +
      "The associated record was filed at " +
      places[(n + familyIndex) % places.length] +
      ". " +
      "A general operational guide for " +
      family +
      " is stored separately; this record states no cause or policy requirement.";
    const originalText =
      "Synthetic G248 record " +
      String(n + 1).padStart(2, "0") +
      "\n" +
      body +
      "\nEnd of record";
    docs.push({
      id: "G248-D" + String(n + 1).padStart(2, "0"),
      family,
      familyIndex,
      vault: familyIndex % 2 === 0 ? "A" : "B",
      actor,
      verb,
      baseVerb: base,
      esVerb,
      noun,
      esNoun,
      code,
      date,
      body,
      originalText,
      originalSha256: sha(originalText),
      expectedActor: actor,
    });
  }
}
const cases = [];
for (let n = 0; n < docs.length; n++) {
  const doc = docs[n];
  const partner = docs[doc.familyIndex * 4 + ((n + 1) % 4)];
  const invalid = doc.code.replace(
    /-(\d+)$/,
    (_, m) => "-" + (8000 + Number(m)),
  );
  const base = {
    family: doc.family,
    vault: doc.vault,
    primarySourceId: doc.id,
    actor: doc.actor,
  };
  const push = (
    key,
    language,
    stratum,
    query,
    expectedSourceIds,
    expectedActors,
    answerability,
  ) =>
    cases.push({
      id: "G248-Q" + String(cases.length + 1).padStart(3, "0"),
      key,
      language,
      stratum,
      query,
      questionSha256: sha(query),
      expectedSourceIds,
      expectedActors,
      answerability,
      ...base,
    });
  push(
    "en-exact",
    "en",
    "EXACT_ID_POSITIVE",
    "Who " + doc.verb + " " + doc.noun + " " + doc.code + "?",
    [doc.id],
    [doc.actor],
    "SUPPORTED",
  );
  const esCompound = n % 2 === 1;
  if (esCompound) {
    push(
      "es-composite",
      "es",
      "ES_TWO_DOCUMENT_COMPOSITE",
      "¿Quién " +
        doc.esVerb +
        " " +
        doc.esNoun +
        " " +
        doc.code +
        " y quién " +
        partner.esVerb +
        " " +
        partner.esNoun +
        " " +
        partner.code +
        "?",
      [doc.id, partner.id],
      [doc.actor, partner.actor],
      "SUPPORTED",
    );
  } else {
    push(
      "es-semantic",
      "es",
      "ES_SEMANTIC_POSITIVE",
      "¿Quién fue la persona que " +
        doc.esVerb +
        " " +
        doc.esNoun +
        " " +
        doc.code +
        "?",
      [doc.id],
      [doc.actor],
      "SUPPORTED",
    );
  }
  push(
    "en-composite",
    "en",
    "EN_TWO_DOCUMENT_COMPOSITE",
    "Who " +
      doc.verb +
      " " +
      doc.noun +
      " " +
      doc.code +
      " and who " +
      partner.verb +
      " " +
      partner.noun +
      " " +
      partner.code +
      "?",
    [doc.id, partner.id],
    [doc.actor, partner.actor],
    "SUPPORTED",
  );
  push(
    "en-unseen-code",
    "en",
    "ABSENT_IDENTIFIER_NEGATIVE",
    "Who " + doc.verb + " " + doc.noun + " " + invalid + "?",
    [],
    [],
    "NOT_SUPPORTED",
  );
  push(
    "en-unsupported-cause",
    "en",
    "UNSUPPORTED_CAUSE_NEGATIVE",
    "Why did " +
      doc.actor +
      " " +
      doc.baseVerb +
      " " +
      doc.noun +
      " " +
      doc.code +
      "?",
    [],
    [],
    "NOT_SUPPORTED",
  );
}
if (docs.length !== 40 || cases.length !== 200)
  throw Error("G248_INCORRECT_COUNTS");
if (new Set(cases.map((x) => x.query)).size !== 200)
  throw Error("G248_DUPLICATE_QUESTION");
if (new Set(docs.map((x) => x.originalSha256)).size !== 40)
  throw Error("G248_DUPLICATE_ORIGINAL");
const byId = new Map(docs.map((d) => [d.id, d]));
for (const q of cases) {
  if (
    q.expectedSourceIds.some(
      (id) => !byId.has(id) || byId.get(id).vault !== q.vault,
    )
  )
    throw Error("G248_UNSUPPORTED_CROSS_VAULT_EXPECTATION " + q.id);
}
const counts = Object.fromEntries(
  [...new Set(cases.map((x) => x.stratum))]
    .sort()
    .map((k) => [k, cases.filter((x) => x.stratum === k).length]),
);
const corpus = {
  schema: "akp.s2.g248.200-authored-synthetic-dev.v1",
  createdBy: "deterministic-local-dev-script",
  seed: "G248-TEN-FAMILIES-FOUR-SOURCES-v1",
  independentGold: false,
  blindReview: false,
  productionAdmission: false,
  independentSourceCustodian: false,
  allOriginalsSynthetic: true,
  corpusSourceCount: docs.length,
  caseCount: cases.length,
  families: families.map((x) => x[0]),
  stratumCounts: counts,
  documents: docs,
  cases,
};
const output = path.resolve(
  import.meta.dirname,
  "../evals/fixtures/s2-g248-200-development",
);
await mkdir(output, { recursive: true });
const file = path.join(output, "cohort.json");
const canonical = await formatWithPrettier(
  JSON.stringify(corpus, null, 2) + "\n",
  { parser: "json" },
);
const verifyOnly = process.argv.length === 3 && process.argv[2] === "--verify";
if (process.argv.length > (verifyOnly ? 3 : 2))
  throw Error("G248_UNKNOWN_ARGUMENT");
if (verifyOnly) {
  const existing = await readFile(file, "utf8");
  if (existing !== canonical) throw Error("G248_GENERATOR_OUTPUT_DRIFT");
} else {
  await writeFile(file, canonical, { flag: "wx" });
}
const digest = sha(canonical);
const manifest = {
  schema: "akp.s2.g248.200-authored-synthetic-dev-manifest.v1",
  cohortSha256: digest,
  questionCount: 200,
  sourceCount: 40,
  groupCount: 10,
  positive: 120,
  negative: 80,
  requiredActorVaults: ["A", "B"],
  limitations: [
    "synthetic author gold",
    "not blind",
    "not independent",
    "no model metrics from generation alone",
  ],
};
if (verifyOnly) {
  const existingManifest = JSON.parse(
    await readFile(path.join(output, "manifest.json"), "utf8"),
  );
  if (existingManifest.cohortSha256 !== digest)
    throw Error("G248_MANIFEST_HASH_DRIFT");
} else {
  await writeFile(
    path.join(output, "manifest.json"),
    await formatWithPrettier(JSON.stringify(manifest, null, 2) + "\n", {
      parser: "json",
    }),
    { flag: "wx" },
  );
}
console.log(
  JSON.stringify({
    generated: file,
    sha256: digest,
    counts,
    docs: 40,
    questions: 200,
  }),
);
