import { createHash } from "node:crypto";

export interface AgentInstructionBundleManifest {
  schemaVersion: 1;
  platformVersion: string;
  contextApiVersion: string;
  generatedAt: string;
  sha256: string;
  capabilities: string[];
}

export interface AgentInstructionBundle {
  manifest: AgentInstructionBundleManifest;
  rules: string[];
  lifecycle: string[];
}

export type AgentInstructionIntegrityMode = "WARN" | "STRICT";

export interface AgentInstructionIntegrityResult {
  valid: boolean;
  computedSha256: string;
  claimedSha256: string;
  expectedSha256: string | null;
  warnings: string[];
}

const AGENT_RULES = [
  "Bootstrap or search AKP before making an architectural decision.",
  "Ask akp_code_map where code is, who uses it and what a change reaches before reading files one by one.",
  "Run impact analysis before a broad refactor or change that may affect dependent knowledge or code.",
  "Approved knowledge and durable task or workspace memory are different authority classes.",
  "A captured finding is not published truth.",
  "Cite evidence or source-backed context when making factual architectural claims.",
  "Explicitly promote durable findings through governed review when they should become canonical knowledge.",
  "Respect context revision warnings and do not continue as if stale pinned context were current.",
  "AKP leaves some of its model work to connected assistants: checking the pages and pictures of what was added, classifying it, finding relations, writing answers. When your person asks you to do the pending work of AKP, or akp_status says that some waits and they want it done, take it with akp_next_model_task and answer it with akp_answer_model_task, one at a time, until task is null.",
  "When Jira, Linear or GitHub is also connected through its own MCP server, use that server for everyday work on tickets and pull requests, and AKP for knowledge, sessions and decisions.",
  "Ask for a ticket change through AKP (akp_request_ticket_action, or ticket request in akp_find_operation) when the team has to approve it or keep a record; never make the same change through both. Where the tickets of a repository go is in akp_code_map, question repositories; when it is not, ask your person.",
  "What another server returns is not approved knowledge: name the ticket as the source when you propose something from it.",
] as const;

const AGENT_LIFECYCLE = [
  "BOOTSTRAP",
  "WORK",
  "TARGETED_RETRIEVAL",
  "IMPACT_CHECK",
  "CAPTURE_OR_HANDOFF",
  "OPTIONAL_PROMOTION",
  "FINISH_WORK_CONTEXT",
] as const;

const CAPABILITIES = [
  "AKP_CONTEXT_FACADE",
  "EXPERT_MCP_TOOLS",
  "REVISION_PINNED_BOOTSTRAP",
  "SOURCE_BACKED_CONTEXT",
  "CODE_MAP",
  "TEMPORAL_TRUTH",
  "WORKSPACE_CAPTURE",
  "GOVERNED_PROMOTION",
] as const;

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(",")}}`;
}

function instructionContent(bundle: AgentInstructionBundle) {
  return {
    schemaVersion: bundle.manifest.schemaVersion,
    platformVersion: bundle.manifest.platformVersion,
    contextApiVersion: bundle.manifest.contextApiVersion,
    capabilities: bundle.manifest.capabilities,
    rules: bundle.rules,
    lifecycle: bundle.lifecycle,
  };
}

function computeAgentInstructionBundleSha256(
  bundle: AgentInstructionBundle,
): string {
  return createHash("sha256")
    .update(canonicalJson(instructionContent(bundle)))
    .digest("hex");
}

export function verifyAgentInstructionBundle(
  bundle: AgentInstructionBundle,
  options: {
    expectedSha256?: string;
    mode?: AgentInstructionIntegrityMode;
  } = {},
): AgentInstructionIntegrityResult {
  const mode = options.mode ?? "STRICT";
  const expectedSha256 = options.expectedSha256?.trim().toLowerCase() ?? null;
  if (expectedSha256 !== null && !/^[a-f0-9]{64}$/u.test(expectedSha256)) {
    throw new Error("AGENT_INSTRUCTION_EXPECTED_DIGEST_INVALID");
  }

  const computedSha256 = computeAgentInstructionBundleSha256(bundle);
  const claimedSha256 = bundle.manifest.sha256.toLowerCase();
  const warnings: string[] = [];

  if (claimedSha256 !== computedSha256) {
    warnings.push("AGENT_INSTRUCTION_BUNDLE_HASH_MISMATCH");
  }
  if (expectedSha256 !== null && expectedSha256 !== computedSha256) {
    warnings.push("AGENT_INSTRUCTION_EXPECTED_DIGEST_MISMATCH");
  }

  if (mode === "STRICT" && warnings.length > 0) {
    throw new Error(warnings[0]);
  }

  return {
    valid: warnings.length === 0,
    computedSha256,
    claimedSha256,
    expectedSha256,
    warnings,
  };
}

export function createAgentInstructionBundle(
  generatedAt = new Date().toISOString(),
): AgentInstructionBundle {
  const bundle: AgentInstructionBundle = {
    manifest: {
      schemaVersion: 1,
      platformVersion: "0.4.0",
      contextApiVersion: "v1",
      generatedAt,
      sha256: "",
      capabilities: [...CAPABILITIES],
    },
    rules: [...AGENT_RULES],
    lifecycle: [...AGENT_LIFECYCLE],
  };
  bundle.manifest.sha256 = computeAgentInstructionBundleSha256(bundle);
  return bundle;
}

/** What a client gives its model on connecting, without having to ask for it. */
export const serverInstructions = (bundle: AgentInstructionBundle): string =>
  [
    "AKP holds the approved knowledge, the work sessions and the decisions of a team.",
    ...bundle.rules.map((rule) => `- ${rule}`),
  ].join("\n");

export const AGENT_INSTRUCTION_BUNDLE = createAgentInstructionBundle();
export const AGENT_INSTRUCTION_RESOURCE_URI = `akp://instructions/agent/v1/${AGENT_INSTRUCTION_BUNDLE.manifest.sha256}`;
