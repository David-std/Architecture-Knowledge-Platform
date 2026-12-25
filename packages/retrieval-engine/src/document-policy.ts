import type { SearchRequest as SearchInput } from "@akp/contracts";

export const TRUST_RANK: Record<string, number> = {
  UNVERIFIED: 0,
  MACHINE_SUPPORTED: 1,
  HUMAN_REVIEWED: 2,
  ATTESTED: 3,
};
/** A rule-themed source or unreviewed projection must not gain mandatory selection priority. */

export function mayPrioritizeGovernedRule(input: {
  kind: string;
  layer: string;
  trust: string;
}): boolean {
  return (
    input.kind === "rule" &&
    input.trust === "HUMAN_REVIEWED" &&
    input.layer !== "source" &&
    input.layer !== "resource"
  );
}
export function kindOf(
  layer: string,
  type: string,
):
  | "rule"
  | "workflow"
  | "concept"
  | "profile"
  | "decision"
  | "example"
  | "counterexample"
  | "evidence"
  | "source" {
  const value = `${layer} ${type}`.toLowerCase();
  if (value.includes("rule") || value.includes("policy")) return "rule";
  if (value.includes("workflow")) return "workflow";
  if (value.includes("profile")) return "profile";
  if (value.includes("decision") || value.includes("adr")) return "decision";
  if (value.includes("counterexample") || value.includes("contraejemplo"))
    return "counterexample";
  if (value.includes("example")) return "example";
  if (value.includes("evidence")) return "evidence";
  if (value.includes("source") || value.includes("resource")) return "source";
  return "concept";
}

/** A per-document unit cap from an option or the deployment variable. */
export function resolveMaxUnitsPerDocument(
  option: number | undefined,
  env: string | undefined = process.env.AKP_RETRIEVAL_MAX_UNITS_PER_DOCUMENT,
): number | undefined {
  const value = option ?? (env ? Number(env) : undefined);
  return value !== undefined &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 16
    ? value
    : undefined;
}

export function internalAnswerabilityCandidateLimit(
  presentationLimit: number,
): number {
  return Math.min(200, Math.max(64, presentationLimit * 4));
}
export function modeAllowsDocumentKind(
  mode: SearchInput["mode"],
  layer: string,
  type: string,
): boolean {
  const raw = layer === "resource" || type === "raw-resource";
  if (mode === "RAW_ONLY") return raw;
  if (mode === "COMPILED_ONLY") return !raw && layer !== "source";
  if (mode === "SOURCE_BACKED") return !raw;
  return true;
}
