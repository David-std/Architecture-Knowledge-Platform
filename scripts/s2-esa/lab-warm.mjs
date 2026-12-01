// Evaluation-only, private Ollama readiness preflight. Never sends source text.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const MODEL_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{1,100}$/u;
const SHA256 = /^[a-f0-9]{64}$/u;
const PRIVATE_BASE = "http://127.0.0.1:11439";
const validRecord = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const digest = (v) => createHash("sha256").update(v).digest("hex");
const fail = (code) => {
  throw new Error(code);
};
const SAFE_SCHEMA_KEYS = new Set([
  "type",
  "additionalProperties",
  "required",
  "properties",
  "items",
  "enum",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "statements",
  "abstained",
  "answerText",
  "text",
  "citationId",
]);
const SAFE_SCHEMA_STRINGS = new Set([
  "object",
  "array",
  "string",
  "boolean",
  "number",
  "integer",
  "null",
  "statements",
  "abstained",
  "answerText",
  "text",
  "citationId",
]);
function onlyStructuralWriterSchema(value, depth = 0) {
  if (depth > 12) return false;
  if (typeof value === "string")
    return (
      SAFE_SCHEMA_STRINGS.has(value) || /^SECTION(?:[1-9]|1[0-6])$/u.test(value)
    );
  if (typeof value === "boolean") return true;
  if (typeof value === "number")
    return Number.isInteger(value) && value >= 0 && value <= 4096;
  if (Array.isArray(value))
    return (
      value.length <= 32 &&
      value.every((v) => onlyStructuralWriterSchema(v, depth + 1))
    );
  if (!validRecord(value)) return false;
  return Object.entries(value).every(
    ([key, v]) =>
      SAFE_SCHEMA_KEYS.has(key) && onlyStructuralWriterSchema(v, depth + 1),
  );
}

export function prepareSyntheticWarmup(actualWriterRequest, keepAlive) {
  const w = actualWriterRequest;
  if (
    !validRecord(w) ||
    typeof w.model !== "string" ||
    !MODEL_NAME.test(w.model)
  )
    fail("INVALID_PINNED_MODEL");
  if (w.stream !== false || w.think !== false || !validRecord(w.options))
    fail("UNSUPPORTED_WRITER_TRANSPORT");
  if (
    !Number.isInteger(w.options.num_ctx) ||
    w.options.num_ctx < 1024 ||
    w.options.num_ctx > 16384 ||
    !Number.isInteger(w.options.num_predict) ||
    w.options.num_predict < 1 ||
    w.options.num_predict > 2048
  )
    fail("INVALID_WRITER_TOKEN_BUDGET");
  if (w.options.temperature !== 0 || !Number.isInteger(w.options.seed))
    fail("UNPINNED_WRITER_PARAMETERS");
  if (
    !validRecord(w.format) ||
    JSON.stringify(w.format).length > 32768 ||
    !onlyStructuralWriterSchema(w.format)
  )
    fail("INVALID_WRITER_FORMAT");
  if (typeof keepAlive !== "string" || !/^[1-9][0-9]?[mh]$/u.test(keepAlive))
    fail("INVALID_KEEP_ALIVE");
  if (w.keep_alive !== undefined && w.keep_alive !== keepAlive)
    fail("KEEP_ALIVE_MISMATCH");
  return {
    model: w.model,
    stream: false,
    think: false,
    format: structuredClone(w.format),
    keep_alive: keepAlive,
    options: {
      temperature: 0,
      seed: w.options.seed,
      num_ctx: w.options.num_ctx,
      num_predict: 1,
    },
    messages: [
      {
        role: "system",
        content: "Local synthetic readiness check; no source material.",
      },
      { role: "user", content: "Return a minimal empty example." },
    ],
  };
}

export function assertPinnedTags(tags, name, expectedDigest) {
  if (
    !SHA256.test(expectedDigest) ||
    !validRecord(tags) ||
    !Array.isArray(tags.models) ||
    !tags.models.some(
      (model) =>
        validRecord(model) &&
        (model.name === name || model.model === name) &&
        model.digest === expectedDigest,
    )
  )
    fail("MODEL_DIGEST_NOT_PINNED");
  return true;
}

export function assertPrivateModelResident(
  ps,
  name,
  expectedDigest,
  expectedContext,
) {
  if (!validRecord(ps) || !Array.isArray(ps.models)) fail("OLLAMA_PS_INVALID");
  const model = ps.models.find(
    (m) =>
      validRecord(m) &&
      (m.name === name || m.model === name) &&
      m.digest === expectedDigest,
  );
  if (!model) fail("MODEL_NOT_RESIDENT_AFTER_WARMUP");
  if (
    !Number.isInteger(model.context_length) ||
    model.context_length !== expectedContext
  )
    fail("CONTEXT_NOT_RESIDENT_AT_WRITER_SIZE");
  return {
    contextLength: model.context_length,
    loadedModelDigest: model.digest,
  };
}

export function verifyPrivatePortOwnership(expectedPid) {
  if (process.platform !== "win32")
    fail("PRIVATE_PORT_OWNER_CHECK_REQUIRES_WINDOWS");
  if (!Number.isInteger(expectedPid) || expectedPid <= 0)
    fail("INVALID_OWNED_PID");
  const ps = [
    "$p=Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 11439 -State Listen",
    "-ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty OwningProcess;",
    "if($null -eq $p){exit 7}; Write-Output $p",
  ].join(" ");
  let result = "";
  try {
    result = execFileSync("powershell.exe", ["-NoProfile", "-Command", ps], {
      encoding: "utf8",
      timeout: 5000,
      windowsHide: true,
    }).trim();
  } catch {
    fail("PRIVATE_PORT_OWNER_UNVERIFIED");
  }
  if (Number(result) !== expectedPid) fail("PRIVATE_PORT_OWNERSHIP_MISMATCH");
  return true;
}

async function requestJson(path, options = {}) {
  const timeoutMs = options.timeoutMs ?? 5000;
  const response = await fetch(PRIVATE_BASE + path, {
    method: options.body ? "POST" : "GET",
    headers: options.body ? { "content-type": "application/json" } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "error",
  });
  if (!response.ok) fail("OLLAMA_HTTP_NOT_SUCCESS_" + String(response.status));
  const body = await response.json();
  if (!validRecord(body)) fail("OLLAMA_RESPONSE_INVALID");
  return body;
}

export async function runPrivateWarmup({
  actualRequest,
  expectedDigest,
  keepAlive,
  ownedPid,
}) {
  verifyPrivatePortOwnership(ownedPid);
  const prepared = prepareSyntheticWarmup(actualRequest, keepAlive);
  const tags = await requestJson("/api/tags");
  assertPinnedTags(tags, prepared.model, expectedDigest);
  const begin = performance.now();
  // The actual Writer sends /api/chat, not /api/generate. Only synthetic text goes here.
  const result = await requestJson("/api/chat", {
    body: prepared,
    timeoutMs: 125000,
  });
  if (result.done !== true) fail("SYNTHETIC_WARMUP_INCOMPLETE");
  const warmupMs = Math.round(performance.now() - begin);
  const ps = await requestJson("/api/ps");
  const ready = assertPrivateModelResident(
    ps,
    prepared.model,
    expectedDigest,
    prepared.options.num_ctx,
  );
  // No model/source output, prompt, or full request bytes are returned.
  return {
    ...ready,
    warmupMs,
    model: prepared.model,
    formatSha256: digest(JSON.stringify(prepared.format)),
    numCtx: prepared.options.num_ctx,
    keepAlive,
    privatePort: 11439,
    readiness: "MODEL_RESIDENT_WITH_WRITER_CONTEXT",
  };
}

function argsFrom(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i]?.startsWith("--") || argv[i + 1] === undefined)
      fail("MISSING_CLI_ARGUMENT");
    const key = argv[i].slice(2);
    if (
      ![
        "writer-request",
        "digest",
        "keep-alive",
        "out",
        "owned-pid",
        "execute-private",
      ].includes(key) ||
      Object.hasOwn(a, key)
    )
      fail("UNKNOWN_CLI_ARGUMENT");
    a[key] = argv[i + 1];
  }
  for (const key of ["writer-request", "digest", "keep-alive", "out"])
    if (!a[key])
      fail("REQUIRED_ARGUMENT_" + key.toUpperCase().replace(/-/gu, "_"));
  if (!SHA256.test(a.digest)) fail("DIGEST_REQUIRED");
  if (a["execute-private"] !== undefined && a["execute-private"] !== "true")
    fail("EXPLICIT_EXECUTION_REQUIRED");
  return a;
}

async function main() {
  const args = argsFrom(process.argv.slice(2));
  const out = resolve(args.out);
  const local = resolve("reports", "local");
  if (!out.startsWith(local + sep))
    fail("OUTPUT_MUST_BE_PRIVATE_REPORTS_LOCAL");
  if (existsSync(out)) fail("NO_OVERWRITE");
  const inputBytes = readFileSync(resolve(args["writer-request"]));
  if (inputBytes.length > 65536) fail("WRITER_TEMPLATE_TOO_LARGE");
  const actualRequest = JSON.parse(inputBytes.toString("utf8"));
  const prepared = prepareSyntheticWarmup(actualRequest, args["keep-alive"]);
  const status = {
    schema: "akp.s2.esa.lab-warm.v1",
    createdUtc: new Date().toISOString(),
    writerRequestSha256: digest(inputBytes),
    modelDigest: args.digest,
    model: prepared.model,
    expectedContext: prepared.options.num_ctx,
    formatSha256: digest(JSON.stringify(prepared.format)),
    keepAlive: args["keep-alive"],
    sourceQuestionForwarded: false,
    privateOnly: true,
    outcome: "PREPARED_NO_NETWORK",
  };
  let failed = false;
  if (args["execute-private"] === "true") {
    try {
      status.result = await runPrivateWarmup({
        actualRequest,
        expectedDigest: args.digest,
        keepAlive: args["keep-alive"],
        ownedPid: Number(args["owned-pid"]),
      });
      status.outcome = "READY";
    } catch (e) {
      status.outcome = "FAILED_CLOSED";
      status.failureCode = e instanceof Error ? e.message : "UNKNOWN_FAILURE";
      failed = true;
    }
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(status, null, 2) + "\n", { flag: "wx" });
  process.stdout.write(
    JSON.stringify({
      outcome: status.outcome,
      context: status.expectedContext,
      receiptSha256: digest(readFileSync(out)),
      failureCode: status.failureCode ?? null,
    }) + "\n",
  );
  if (failed) process.exitCode = 1;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main().catch((e) => {
    process.stderr.write(
      "ESA_LAB_WARM_FAILED: " +
        (e instanceof Error ? e.message : "UNKNOWN") +
        "\n",
    );
    process.exitCode = 1;
  });
