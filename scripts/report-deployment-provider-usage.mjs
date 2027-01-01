#!/usr/bin/env node
/**
 * Deployment provider usage record.
 *
 * States which optional providers a deployment explicitly configures and,
 * when a running API is given, how often each was selected, failed or fell
 * back. It reads only configuration names and enumerated values, the
 * extractor's capability list and the operator health counters; it never
 * prints a URL, model path, key, document, path or identity.
 *
 *   node scripts/report-deployment-provider-usage.mjs [--env-file <file>]
 *     [--no-process-env] [--extractor-url <url>] [--api-url <url>]
 *     [--out <dir>] [--stdout]
 *
 * `--api-url` reads GET /v1/operator/health with AKP_OPERATOR_TOKEN (an
 * admin bearer token). `--extractor-url` reads GET /v1/capabilities with
 * AKP_EXTRACTOR_TOKEN. Output goes to reports/local/ (ignored by Git).
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function parseArguments(argv) {
  const options = {
    envFiles: [],
    processEnv: true,
    extractorUrl: null,
    apiUrl: null,
    out: path.join(root, "reports", "local"),
    stdout: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const value = () => {
      const next = argv[++index];
      if (!next) throw new Error(`${argument} requires a value`);
      return next;
    };
    if (argument === "--env-file") options.envFiles.push(value());
    else if (argument === "--no-process-env") options.processEnv = false;
    else if (argument === "--extractor-url") options.extractorUrl = value();
    else if (argument === "--api-url") options.apiUrl = value();
    else if (argument === "--out") options.out = path.resolve(value());
    else if (argument === "--stdout") options.stdout = true;
    else throw new Error(`Unknown argument ${argument}`);
  }
  return options;
}

/** KEY=VALUE lines; comments and blank lines are ignored. */
export function parseEnvFile(text) {
  const env = {};
  for (const line of text.split(/\r?\n/u)) {
    const match = line.match(/^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*)\s*$/u);
    if (!match) continue;
    env[match[1]] = match[2].replace(/^(['"])(.*)\1$/u, "$2");
  }
  return env;
}

const yes = (value) => (value ? "YES" : "NO");
const set = (env, key) => Boolean(env[key]?.trim());
const enabled = (env, key) => env[key]?.trim().toLowerCase() === "true";
const oneOf = (env, key, allowed, fallback) => {
  const value = env[key]?.trim();
  if (!value) return fallback;
  return allowed.includes(value) ? value : "INVALID";
};

/** Loopback or remote, never the address itself. */
export function endpointResidency(value) {
  if (!value?.trim()) return null;
  try {
    const host = new URL(value).hostname.replace(/^\[|\]$/gu, "");
    return host === "localhost" ||
      host === "::1" ||
      /^127\./u.test(host) ||
      host.endsWith(".internal") ||
      !host.includes(".")
      ? "LOCAL_NETWORK"
      : "REMOTE";
  } catch {
    return "INVALID";
  }
}

/**
 * One row per provider class. `configured` is YES when the deployment
 * explicitly turns the provider on, NO when it does not, NOT_QUERIED when only
 * the extractor can tell and it was not queried, and DATA_DEPENDENT when use
 * follows from indexes or requests rather than configuration. It says nothing
 * about use, which only the counters show.
 */
export function configuredProviders(env, extractor) {
  const adapter = (name) => {
    if (!extractor) return "NOT_QUERIED";
    const found = extractor.adapters?.find((entry) => entry.adapter === name);
    return found?.status ?? "NOT_REGISTERED";
  };
  const adapterConfigured = (name) =>
    extractor ? (adapter(name) === "CONFIGURED" ? "YES" : "NO") : "NOT_QUERIED";
  const verifier = oneOf(
    env,
    "AKP_EVIDENCE_VERIFIER_PROVIDER",
    [
      "disabled",
      "local-multilingual-qa",
      "contextual-cross-encoder",
      "cross-encoder-reader",
    ],
    "disabled",
  );
  const transform = oneOf(
    env,
    "AKP_QUERY_TRANSFORM_PROVIDER",
    [
      "disabled",
      "deterministic-decomposer",
      "local-translation",
      "openai-compatible-translation",
    ],
    enabled(env, "AKP_QUERY_TRANSFORM_ENABLED")
      ? "deterministic-decomposer"
      : "disabled",
  );
  const answerProvider = oneOf(
    env,
    "AKP_ANSWER_WRITER_PROVIDER",
    ["ollama", "anthropic"],
    "ollama",
  );
  const selection = set(env, "AKP_DOCUMENT_INTELLIGENCE_SELECTION");
  const fabricMode = oneOf(
    env,
    "AKP_CONTEXT_FABRIC_MODE",
    ["SOLO_LOCAL", "GIT_SYNC_SMALL_TEAM", "TEAM_NODE", "FEDERATED_ORG"],
    "SOLO_LOCAL",
  );
  return [
    {
      capability: "extraction",
      provider: "docling",
      configured: adapterConfigured("docling"),
      detail: `extractor adapter ${adapter("docling")}; benchmark routing selection ${selection ? "set" : "not set"}`,
    },
    {
      capability: "ocr",
      provider: "rapidocr",
      configured: adapterConfigured("rapidocr"),
      detail: `extractor adapter ${adapter("rapidocr")}`,
    },
    {
      capability: "ocr",
      provider: "tesseract-ocr",
      configured: adapterConfigured("tesseract-ocr"),
      detail: `extractor adapter ${adapter("tesseract-ocr")}`,
    },
    {
      capability: "extraction",
      provider: "openai-compatible-transcription",
      configured: yes(set(env, "AKP_TRANSCRIPTION_MODEL")),
      detail: `AKP_TRANSCRIPTION_MODEL ${set(env, "AKP_TRANSCRIPTION_MODEL") ? "set" : "not set"}; extractor adapter ${adapter("openai-compatible-transcription")}`,
    },
    {
      capability: "extraction",
      provider: "vision-captioning",
      configured: yes(
        set(env, "AKP_VISION_ENDPOINT") && set(env, "AKP_VISION_MODEL"),
      ),
      detail: `endpoint ${endpointResidency(env.AKP_VISION_ENDPOINT) ?? "not set"}`,
    },
    {
      capability: "visual-pages",
      provider: oneOf(env, "AKP_VISUAL_PROVIDER", ["siglip"], "none"),
      configured: yes(enabled(env, "AKP_VISUAL_ENABLED")),
      detail: `AKP_VISUAL_ENABLED ${enabled(env, "AKP_VISUAL_ENABLED")}`,
    },
    {
      capability: "nli-qa",
      provider: verifier,
      configured: yes(
        verifier === "local-multilingual-qa" ||
          verifier === "contextual-cross-encoder",
      ),
      detail: `mode ${oneOf(env, "AKP_EVIDENCE_VERIFIER_MODE", ["SHADOW", "ENFORCE", "LAYERED"], "SHADOW")}`,
    },
    {
      capability: "passage-reading",
      provider: "local-multilingual-qa",
      configured: yes(enabled(env, "AKP_PASSAGE_READER_ENABLED")),
      detail: `AKP_PASSAGE_READER_ENABLED ${enabled(env, "AKP_PASSAGE_READER_ENABLED")}, AKP_PASSAGE_READER_CONFIRMS ${enabled(env, "AKP_PASSAGE_READER_CONFIRMS")}`,
    },
    {
      capability: "reader",
      provider: "openai-compatible-reader",
      configured: yes(verifier === "cross-encoder-reader"),
      detail: `endpoint ${endpointResidency(env.AKP_EVIDENCE_READER_BASE_URL) ?? "not set"}`,
    },
    {
      capability:
        transform === "openai-compatible-translation"
          ? "translation"
          : "query-transform",
      provider: transform,
      configured: yes(transform !== "disabled"),
      detail:
        transform === "openai-compatible-translation"
          ? `endpoint ${endpointResidency(env.AKP_QUERY_TRANSLATION_BASE_URL) ?? "not set"}`
          : "local",
    },
    {
      capability: "reranker",
      provider: "local-bge-reranker-v2-m3-relevance",
      configured: yes(enabled(env, "AKP_BGE_RERANK_ENABLED")),
      detail:
        "deployment default; a knowledge base's retrieval settings can also turn it on",
    },
    {
      capability: "vector",
      provider: "local-embeddings",
      configured: yes(enabled(env, "AKP_VECTOR_ENABLED")),
      detail: `AKP_VECTOR_ENABLED ${enabled(env, "AKP_VECTOR_ENABLED")}`,
    },
    {
      capability: "graph",
      provider: "graph",
      configured: "DATA_DEPENDENT",
      detail:
        "data-dependent: used when a question is planned as impact analysis",
    },
    {
      capability: "entity-graph",
      provider: "entity-graph",
      configured: yes(enabled(env, "AKP_ENTITY_GRAPH_ENABLED")),
      detail:
        "beta, deployment default; a knowledge base's retrieval settings can also turn it on",
    },
    {
      capability: "federation",
      provider: "multi-vault",
      configured: "DATA_DEPENDENT",
      detail:
        "request-dependent: counted per retrieval over more than one vault",
    },
    {
      capability: "federation",
      provider: "context-fabric-remote-query",
      configured: yes(fabricMode === "FEDERATED_ORG"),
      detail: `AKP_CONTEXT_FABRIC_MODE ${fabricMode}; a node's database claim overrides it`,
    },
    {
      capability: "code-graph",
      provider: "akp-code-map",
      configured: "DATA_DEPENDENT",
      detail: "made by `akp project push`; counted per map that arrives",
    },
    {
      capability: "model-route",
      provider:
        answerProvider === "anthropic"
          ? "anthropic-answer-writer"
          : "local-answer-writer",
      configured: yes(enabled(env, "AKP_ANSWER_ENABLED")),
      detail: `AKP_ANSWER_ENABLED ${enabled(env, "AKP_ANSWER_ENABLED")}; provider ${answerProvider}`,
    },
    {
      capability: "model-route",
      provider: "model-role-policies",
      configured: yes(set(env, "AKP_MODEL_ROLE_POLICIES_JSON")),
      detail:
        "deployment model-role routes (community summaries); per-space model roles live in the database and show in the counters",
    },
  ];
}

async function fetchJson(url, headers) {
  const response = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok)
    throw new Error(`HTTP ${response.status} from ${new URL(url).pathname}`);
  return response.json();
}

export function renderMarkdown(report) {
  const lines = [
    "# Deployment provider usage",
    "",
    `Generated ${report.generatedAt} by \`scripts/report-deployment-provider-usage.mjs\`.`,
    `Configuration sources: ${report.sources.join(", ")}.`,
    "",
    "## Configured providers",
    "",
    "| Class | Provider | Configured | Detail |",
    "| --- | --- | --- | --- |",
    ...report.configured.map(
      (row) =>
        `| ${row.capability} | ${row.provider} | ${row.configured} | ${row.detail} |`,
    ),
    "",
    "## Runtime activation",
    "",
  ];
  if (!report.activation) {
    lines.push("Not read: no `--api-url` given.");
  } else {
    lines.push(
      `API process counters since ${report.activation.api.since}.`,
      "",
      "| Class | Provider | Outcome | Count |",
      "| --- | --- | --- | --- |",
      ...report.activation.api.counters.map(
        (row) =>
          `| ${row.capability} | ${row.provider} | ${row.outcome} | ${row.count} |`,
      ),
      "",
      "Extraction attempts from the job history:",
      "",
      "| Media type | Extractor | Attempts | Succeeded | Failed | Fallback | OCR requested |",
      "| --- | --- | --- | --- | --- | --- | --- |",
      ...report.activation.extraction.map(
        (row) =>
          `| ${row.media_type ?? "-"} | ${row.provider ?? "-"} | ${row.attempts} | ${row.succeeded} | ${row.failed} | ${row.fallback} | ${row.ocr_requested} |`,
      ),
    );
  }
  return `${lines.join("\n")}\n`;
}

export async function buildReport(options, processEnv = process.env) {
  const env = {};
  const sources = [];
  for (const file of options.envFiles) {
    Object.assign(env, parseEnvFile(await readFile(file, "utf8")));
    sources.push(path.basename(file));
  }
  if (options.processEnv) {
    for (const [key, value] of Object.entries(processEnv))
      if (key.startsWith("AKP_") && value !== undefined) env[key] = value;
    sources.push("process environment");
  }
  const extractor = options.extractorUrl
    ? await fetchJson(
        `${options.extractorUrl.replace(/\/+$/u, "")}/v1/capabilities`,
        { "x-akp-extractor-token": processEnv.AKP_EXTRACTOR_TOKEN ?? "" },
      )
    : null;
  let activation = null;
  if (options.apiUrl) {
    const token = processEnv.AKP_OPERATOR_TOKEN;
    if (!token)
      throw new Error("AKP_OPERATOR_TOKEN is required with --api-url");
    const health = await fetchJson(
      `${options.apiUrl.replace(/\/+$/u, "")}/v1/operator/health`,
      { authorization: `Bearer ${token}` },
    );
    activation = health.providerActivation ?? null;
  }
  return {
    generatedAt: new Date().toISOString(),
    sources: sources.length ? sources : ["none"],
    extractorQueried: Boolean(extractor),
    configured: configuredProviders(env, extractor),
    activation,
  };
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const report = await buildReport(options);
  const markdown = renderMarkdown(report);
  if (options.stdout) {
    process.stdout.write(markdown);
    return;
  }
  await mkdir(options.out, { recursive: true });
  await writeFile(
    path.join(options.out, "deployment-provider-usage.json"),
    `${JSON.stringify(report, null, 2)}\n`,
  );
  await writeFile(
    path.join(options.out, "deployment-provider-usage.md"),
    markdown,
  );
  process.stdout.write(
    `Wrote ${path.relative(root, path.join(options.out, "deployment-provider-usage.{json,md}"))}\n`,
  );
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
