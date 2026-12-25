export function assertVaultScope(vaultId: string): void {
  if (!vaultId.trim()) throw new Error("VAULT_SCOPE_REQUIRED");
}

/**
 * Warnings that record a declared configuration rather than an index defect. While
 * the vector channel stays off pending the benchmark decision, its missing
 * generation is the configured posture, not a broken index.
 */
const CONFIGURED_ABSENCE_WARNINGS = new Set([
  "VECTOR_DISABLED_PENDING_BENCHMARK",
]);

/**
 * Lexical, graph and context-pack revisions are written at `corpusRevision` by the
 * index revision marker statement, so the served channels are consistent by construction. Vector is
 * the only channel that can lag, and it counts against consistency only when the
 * deployment actually serves it — otherwise every answer would be reported degraded
 * and the signal would carry no information.
 */
export function vaultIndexRevisionStatus(
  corpusRevision: string,
  vectorRevision: string | null,
  warnings: readonly string[],
): "CONSISTENT" | "DEGRADED" {
  if (vectorRevision === corpusRevision && warnings.length === 0) {
    return "CONSISTENT";
  }
  return warnings.length > 0 &&
    warnings.every((warning) => CONFIGURED_ABSENCE_WARNINGS.has(warning))
    ? "CONSISTENT"
    : "DEGRADED";
}
