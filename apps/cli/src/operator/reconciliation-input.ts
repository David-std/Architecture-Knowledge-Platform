export const QUARANTINE_DISPOSITIONS = [
  "RECOVERED_REPLAYED",
  "SUPERSEDED_BY_VERIFIED_PROJECTION",
  "IRRECOVERABLE_RECONCILED",
] as const;
export type QuarantineDisposition = (typeof QUARANTINE_DISPOSITIONS)[number];

export const INGEST_DISPOSITIONS = [
  "TERMINAL_FIXTURE_DISPOSITION",
  "SUPERSEDED_BY_VERIFIED_PROJECTION",
  "IRRECOVERABLE_RECONCILED",
] as const;
export type IngestDisposition = (typeof INGEST_DISPOSITIONS)[number];

export function parseDisposition<T extends string>(
  allowed: readonly T[],
  value: string,
  label: string,
): T {
  if (!(allowed as readonly string[]).includes(value)) {
    throw new Error(`Invalid ${label} disposition.`);
  }
  return value as T;
}

export function parseEvidenceObject(value: string): Record<string, unknown> {
  let evidence: unknown;
  try {
    evidence = JSON.parse(value);
  } catch {
    throw new Error("--evidence must be a JSON object.");
  }
  if (!evidence || Array.isArray(evidence) || typeof evidence !== "object") {
    throw new Error("--evidence must be a JSON object.");
  }
  return evidence as Record<string, unknown>;
}
