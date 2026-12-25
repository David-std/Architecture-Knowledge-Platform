import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const root = path.resolve(import.meta.dirname, "..");
const classificationPath = "reports/repository-file-classification.json";
const categories = new Set([
  "PRODUCT_CODE",
  "PRODUCT_CONTRACT",
  "PRODUCT_TEST",
  "PRODUCT_EVAL",
  "PRODUCT_DOCUMENTATION",
  "MIGRATION",
  "FIXTURE_GENERIC",
  "GENERATED_CANONICAL",
  "UNKNOWN",
]);

const allowedRootFiles = new Set([
  ".env.example",
  ".gitattributes",
  ".gitignore",
  ".prettierignore",
  ".prettierrc.json",
  "AGENTS.md",
  "ARCHITECTURE.md",
  "CHANGELOG.md",
  "CONTRIBUTING.md",
  "LICENSE",
  "LICENSE.md",
  "THIRD_PARTY_NOTICES.md",
  "README.md",
  ".dockerignore",
  "Dockerfile",
  "dependency-cruiser.cjs",
  "docker-compose.team-node.yml",
  "docker-compose.yml",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.base.json",
  "turbo.json",
]);
const allowedRootDirectories = new Set([
  ".github",
  "apps",
  "contracts",
  "db",
  "docs",
  "evals",
  "examples",
  "ops",
  "packages",
  "patches",
  "policies",
  "reports",
  "scripts",
  "test",
]);

function repositoryFiles() {
  const output = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard"],
    { cwd: root, encoding: "utf8" },
  );
  const files = output
    .split(/\r?\n/)
    .map((file) => file.replaceAll("\\", "/"))
    .filter(Boolean)
    .filter((file) => existsSync(path.join(root, file)));
  return [...new Set(files)].sort((left, right) => left.localeCompare(right));
}

function classify(file) {
  if (file === classificationPath) {
    return ["GENERATED_CANONICAL", "generated repository inventory"];
  }
  if (/^db\/migrations\/\d+_.+\.sql$/.test(file)) {
    return ["MIGRATION", "append-only database migration"];
  }
  if (/^evals\/generic\//.test(file)) {
    return ["PRODUCT_EVAL", "corpus-agnostic product evaluation"];
  }
  if (/^evals\/registered\//.test(file)) {
    return ["PRODUCT_EVAL", "versioned registered product evaluation"];
  }
  if (/^evals\/schemas\//.test(file)) {
    return ["PRODUCT_CONTRACT", "evaluation case schema contract"];
  }
  if (/^evals\/fixtures\//.test(file) || /^test\/fixtures\//.test(file)) {
    return ["FIXTURE_GENERIC", "portable test or evaluation fixture"];
  }
  if (
    /(^|\/)(test|tests)\//.test(file) ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file) ||
    /^apps\/extractor\/tests\//.test(file)
  ) {
    return ["PRODUCT_TEST", "executable product test"];
  }
  if (/^patches\/[A-Za-z0-9._@-]+\.patch$/.test(file)) {
    return ["PRODUCT_CONTRACT", "versioned patched dependency contract"];
  }
  if (/^contracts\//.test(file) || file === "pnpm-lock.yaml") {
    return ["PRODUCT_CONTRACT", "versioned interface or dependency contract"];
  }
  if (/^examples\//.test(file)) {
    return ["PRODUCT_DOCUMENTATION", "reference client example"];
  }
  if (/^reports\//.test(file)) {
    return ["GENERATED_CANONICAL", "reproducible product report"];
  }
  if (
    /^(?:docs\/|README\.md$|AGENTS\.md$|ARCHITECTURE\.md$|CONTRIBUTING\.md$|CHANGELOG\.md$|THIRD_PARTY_NOTICES\.md$)/.test(
      file,
    )
  ) {
    return ["PRODUCT_DOCUMENTATION", "product documentation"];
  }
  if (
    /^(?:apps|packages|scripts)\//.test(file) ||
    /^(?:dependency-cruiser\.cjs|Dockerfile|docker-compose(?:\.[A-Za-z0-9-]+)?\.yml|turbo\.json|tsconfig\.base\.json)$/.test(
      file,
    )
  ) {
    return ["PRODUCT_CODE", "runtime, build or operational code"];
  }
  if (
    /^(?:ops\/|policies\/|\.github\/|\.env\.example$|\.dockerignore$|\.gitattributes$|\.gitignore$|\.prettierignore$|\.prettierrc\.json$|package\.json$|pnpm-workspace\.yaml$|LICENSE(?:\.md)?$)/.test(
      file,
    )
  ) {
    return ["PRODUCT_CONTRACT", "configuration or policy contract"];
  }
  return ["UNKNOWN", "no maintained classification rule"];
}

const iterationResidue = [
  /^GOAL_.*\.md$/i,
  /_GOAL\.md$/i,
  /_PROGRESS\.md$/i,
  /^PROGRESS_.*\.md$/i,
  /_ITERATION\.md$/i,
  /^ITERATION_.*\.md$/i,
  /_AMENDMENT\.md$/i,
  /_NEXT_STEPS\.md$/i,
  /^NEXT_STEPS\.md$/i,
  /^WORKLOG.*\.md$/i,
  /^SCRATCH.*\.md$/i,
  /^TEMP(?:[_.-].*)?\.md$/i,
  /_DRAFT_PLAN\.md$/i,
  /_HANDOFF_TEMP\.md$/i,
  /^IMPLEMENTATION_NOTES_.*\.md$/i,
];
const constructionDocumentName =
  /^(?:COMPETITIVE_AUDIT|DOCUMENT_INTELLIGENCE_BENCHMARK|EVENT_DRIVEN_VALIDATION_REPORT|GENERICITY_AUDIT|IMPLEMENTATION_REPORT|MIGRATION_REPORT|PROJECT_STATE|REMAINING_REAL_GAPS|REPOSITORY_HYGIENE_REPORT|RESEARCH_LOG|RETRIEVAL_BENCHMARK|SECURITY_REPORT|TRACEABILITY|VALIDATION_REPORT)\.md$/i;
const phasePathToken = /(?:^|[\/_.-])p\d+(?=$|[\/_.-])/i;
const phaseLabel =
  /\bP(?:[0-9]|1[0-2])(?:\.\d+)?\b|(?:^|[^A-Za-z0-9])p(?:[0-9]|1[0-2])[-_:]/;
// Delivery-stage codes (S2, G25, W3...) describe when work happened, not what
// a module does. Existing ones are frozen in a baseline that may only shrink.
const stageCodedPathToken = /(?:^|[\/_.-])(?:s\d|g\d{2,3}|w\d)(?=$|[\/_.-])/i;
const stageCodedExport =
  /\bexport\s+(?:async\s+)?(?:function|const|let|type|interface|class|enum)\s+[A-Za-z]*(?:S\d|G\d{2,3})(?=[A-Z_])/;
const stageBaselinePath = "policies/stage-coded-path-baseline.json";
// Evaluation labels (S2, G36, run numbers) inside product code: schema ids,
// writer and transformer ids, signature domains, flags and error codes. Old
// identifiers are renamed through a versioned migration, never aliased. S3
// is left out of the identifier forms because it also names object storage.
const evaluationLabelInProductCode = [
  /\bakp\.[sgw]\d+\./i,
  /\bAKP:[SGW]\d+:/i,
  /["'`](?:s(?!3)\d|g\d{2,3})[:-](?!\/\/)/i,
  /\bAKP_(?:S\d|G\d{2,3})_/,
  /[a-z](?:S(?!3)\d|G\d{2,3})(?=[A-Z_])/,
  /\b(?:S(?!3)\d|G\d{2,3})_[A-Z]/,
  /\bG\d{2,3}\b/,
];
// Exact, time-bounded exceptions: start-up refuses these retired flag names.
const evaluationLabelExceptions = new Map([
  [
    "apps/api/src/runtime-config.ts",
    /\bAKP_S2_BGE_RERANK_(?:ENABLED|MAX_CANDIDATES)\b/g,
  ],
]);
function isProductCode(file) {
  return (
    /^(?:apps|packages)\/[^/]+\/src\//.test(file) ||
    file.startsWith("apps/extractor/app/") ||
    file.startsWith("contracts/")
  );
}
const dateCodedPath = /(?:^|[\/_.-])20\d{2}(?:[-_.]?\d{2}){2}(?=$|[\/_.-])/;
const smokeToken = /\bsmoke\b/i;
const constructionMarker = /\b(?:TODO|FIXME|HACK)\b/;
const constructionNarrative =
  /\b(?:later|next)\s+(?:[A-Za-z-]+\s+){0,2}phase\b|\bin this phase\b/i;
const assistantToolResidue = /\b(?:ChatGPT|Codex|Claude)\b/i;
// The page that tells a person how to connect their assistant has to name it.
const namesAssistants = new Set(["apps/web/lib/assistants.ts"]);
const legacyVerificationToken =
  /\b(?:final-proof|recovery-proof|federation-proof|two-node-proof)\b/i;
const legacyProofCommand =
  /\bproof:(?:baseline-evidence|capabilities|upgrade-migrations|evidence|parity-exclusions)\b/i;
const labResidue =
  /\b(?:temporary experiment|experimental branch|scratch branch|ai-generated|generated by ai)\b/i;
function activeGuidanceOrAutomation(file) {
  if (/^(?:README|AGENTS|ARCHITECTURE|CONTRIBUTING|CHANGELOG)\.md$/.test(file))
    return true;
  if (/^docs\/.*\.md$/.test(file)) return true;
  if (file === ".env.example" || file === "docker-compose.yml") return true;
  if (/^(?:\.github|ops|policies)\/.*\.(?:md|json|ya?ml)$/.test(file))
    return true;
  if (/^scripts\/.*\.(?:mjs|cjs|js|ts|ps1|py|sh)$/.test(file)) return true;
  return false;
}

function normalizedPathText(content) {
  let normalized = content;
  while (normalized.includes("\\\\")) {
    normalized = normalized.replaceAll("\\\\", "\\");
  }
  return normalized;
}

function portabilityFailures(file, content) {
  const normalized = normalizedPathText(content);
  const failures = [];
  if (/\b[A-Za-z]:\\Users\\[^\\\r\n]+\\/i.test(normalized))
    failures.push(`PERSONAL_WINDOWS_PATH ${file}`);
  if (/\/Users\/[^/\s]+(?:\/|$)/i.test(normalized))
    failures.push(`PERSONAL_MAC_PATH ${file}`);
  for (const match of normalized.matchAll(/\/home\/([^/\s]+)(?:\/|$)/gi)) {
    const user = String(match[1]).toLowerCase();
    if (!["node", "runner", "root", "postgres", "app"].includes(user)) {
      failures.push(`PERSONAL_LINUX_PATH ${file}`);
      break;
    }
  }
  if (/\bfile:\/\//i.test(normalized))
    failures.push(`FILE_URI_IN_GUIDANCE_OR_AUTOMATION ${file}`);
  return failures;
}

function isTextCandidate(file) {
  return (
    /\.(?:[cm]?[jt]sx?|json|ya?ml|md|sql|py|ps1|sh|txt)$/.test(file) ||
    file === ".env.example"
  );
}

const files = repositoryFiles();
const entries = files.map((file) => {
  const [category, reason] = classify(file);
  return { path: file, category, reason };
});
const failures = [];
const stageBaseline = new Set(
  existsSync(path.join(root, stageBaselinePath))
    ? JSON.parse(readFileSync(path.join(root, stageBaselinePath), "utf8")).paths
    : [],
);

for (const entry of entries) {
  if (!categories.has(entry.category) || entry.category === "UNKNOWN")
    failures.push(`UNCLASSIFIED ${entry.path}`);

  const [rootEntry] = entry.path.split("/", 1);
  if (!entry.path.includes("/")) {
    if (!allowedRootFiles.has(entry.path))
      failures.push(`ROOT_FILE_NOT_ALLOWED ${entry.path}`);
  } else if (!allowedRootDirectories.has(rootEntry)) {
    failures.push(`ROOT_DIRECTORY_NOT_ALLOWED ${rootEntry}`);
  }

  const name = path.posix.basename(entry.path);
  if (iterationResidue.some((pattern) => pattern.test(name)))
    failures.push(`ITERATION_RESIDUE ${entry.path}`);
  if (constructionDocumentName.test(name))
    failures.push(`CONSTRUCTION_DOCUMENT ${entry.path}`);
  if (/^docs\/(?:archive|assurance\/archive)\//.test(entry.path))
    failures.push(`CONSTRUCTION_ARCHIVE_IN_PRODUCT_TREE ${entry.path}`);
  if (
    entry.path.startsWith("docs/assurance/") &&
    entry.path !== "docs/assurance/README.md" &&
    !/^docs\/assurance\/releases\/v\d+\.\d+\.\d+\/README\.md$/.test(entry.path)
  )
    failures.push(`ASSURANCE_LAYOUT_NOT_RELEASE_ORIENTED ${entry.path}`);
  if (phasePathToken.test(entry.path))
    failures.push(`PHASE_CODED_PATH ${entry.path}`);
  if (stageCodedPathToken.test(entry.path) && !stageBaseline.has(entry.path))
    failures.push(`STAGE_CODED_PATH ${entry.path}`);
  if (dateCodedPath.test(entry.path))
    failures.push(`DATE_CODED_PATH ${entry.path}`);
  if (smokeToken.test(entry.path))
    failures.push(`SMOKE_NAMING_RESIDUE ${entry.path}`);
  if (legacyVerificationToken.test(entry.path))
    failures.push(`LEGACY_VERIFICATION_NAMING ${entry.path}`);
  if (
    entry.path !== classificationPath &&
    /^reports\/.*\.json$/i.test(entry.path)
  )
    failures.push(`GENERATED_REPORT_TRACKED ${entry.path}`);

  if (!isTextCandidate(entry.path)) continue;
  const content = readFileSync(path.join(root, entry.path), "utf8");

  if (activeGuidanceOrAutomation(entry.path)) {
    failures.push(...portabilityFailures(entry.path, content));
  }

  const constructionScanExcluded =
    entry.path === "scripts/validate-repository-hygiene.mjs" ||
    entry.path === "scripts/validate-docs.mjs" ||
    entry.path === "pnpm-lock.yaml" ||
    entry.path.endsWith("/uv.lock") ||
    /^db\/migrations\//.test(entry.path) ||
    /^evals\/fixtures\//.test(entry.path) ||
    /^test\/fixtures\//.test(entry.path);

  if (
    /^(?:apps|packages)\/[^/]+\/src\//.test(entry.path) &&
    stageCodedExport.test(content)
  )
    failures.push(`STAGE_CODED_IDENTIFIER ${entry.path}`);

  if (isProductCode(entry.path)) {
    const exception = evaluationLabelExceptions.get(entry.path);
    const scanned = exception ? content.replace(exception, "") : content;
    if (evaluationLabelInProductCode.some((pattern) => pattern.test(scanned)))
      failures.push(`EVALUATION_LABEL_IN_PRODUCT_CODE ${entry.path}`);
  }

  if (!constructionScanExcluded) {
    const registeredWorkstreamIds =
      entry.path === "evals/registered/v0.4-deep-spec-traceability.json" ||
      entry.path === "scripts/deep-spec-traceability.mjs";
    if (!registeredWorkstreamIds && phaseLabel.test(content))
      failures.push(`PHASE_LABEL_RESIDUE ${entry.path}`);
    if (smokeToken.test(content))
      failures.push(`SMOKE_TERMINOLOGY_RESIDUE ${entry.path}`);
    if (constructionMarker.test(content))
      failures.push(`CONSTRUCTION_MARKER ${entry.path}`);
    if (constructionNarrative.test(content))
      failures.push(`CONSTRUCTION_NARRATIVE ${entry.path}`);
    if (assistantToolResidue.test(content) && !namesAssistants.has(entry.path))
      failures.push(`ASSISTANT_TOOL_RESIDUE ${entry.path}`);
    if (legacyVerificationToken.test(content))
      failures.push(`LEGACY_VERIFICATION_TERMINOLOGY ${entry.path}`);
    if (legacyProofCommand.test(content))
      failures.push(`LEGACY_PROOF_COMMAND ${entry.path}`);
    if (labResidue.test(content)) failures.push(`LAB_RESIDUE ${entry.path}`);
  }
}

const trackedPaths = new Set(entries.map((entry) => entry.path));
for (const baselinePath of stageBaseline) {
  if (!trackedPaths.has(baselinePath))
    failures.push(`STAGE_BASELINE_STALE ${baselinePath}`);
}

// The Team Node image installs dependencies from the workspace manifests it
// copies before the source; a package left out builds without its libraries.
const dockerfile = readFileSync(path.join(root, "Dockerfile"), "utf8");
for (const manifest of files.filter((candidate) =>
  /^(?:apps|packages)\/[^/]+\/package\.json$/.test(candidate),
)) {
  const directory = path.posix.dirname(manifest);
  if (!dockerfile.includes(`COPY ${manifest} ${directory}/`))
    failures.push(`IMAGE_MANIFEST_MISSING ${manifest}`);
}

const fixedUuidPattern =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
for (const file of files.filter(
  (candidate) =>
    /^(?:apps\/api\/src|apps\/mcp|apps\/cli|apps\/web)\//.test(candidate) &&
    !/(^|\/)(?:test|tests)\//.test(candidate) &&
    !/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(candidate),
)) {
  if (!isTextCandidate(file)) continue;
  const content = readFileSync(path.join(root, file), "utf8");
  if (fixedUuidPattern.test(content))
    failures.push(`GENERICITY_FIXED_UUID ${file}`);
}

const payload = `${JSON.stringify({ schemaVersion: 4, files: entries }, null, 2)}\n`;
if (process.argv.includes("--write")) {
  writeFileSync(path.join(root, classificationPath), payload, "utf8");
} else if (!existsSync(path.join(root, classificationPath))) {
  failures.push(`MISSING_CLASSIFICATION ${classificationPath}`);
} else {
  const currentClassification = readFileSync(
    path.join(root, classificationPath),
    "utf8",
  );
  if (currentClassification !== payload) {
    failures.push(`STALE_CLASSIFICATION ${classificationPath}`);
  }
}

if (failures.length > 0) {
  console.error(JSON.stringify({ status: "FAILED", failures }, null, 2));
  process.exitCode = 1;
} else {
  console.log(
    JSON.stringify(
      { status: "PASSED", files: entries.length, classificationPath },
      null,
      2,
    ),
  );
}
