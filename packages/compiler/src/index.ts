import { z } from "zod";
import { ReviewCompilationContext } from "./contracts.js";

export const Disposition = z.enum(["NEW", "UPDATE", "DISPUTED", "NO_MATERIAL"]);

export const ProposedFileChange = z.object({
  path: z.string().min(1),
  operation: z.enum(["CREATE", "UPDATE", "SUPERSEDE", "ARCHIVE"]),
  baseContentHash: z.string().optional(),
  content: z.string(),
  reasons: z.array(z.string()).min(1),
  evidenceIds: z.array(z.string()).default([]),
});

export const CompilationPlan = z.object({
  sourceId: z.string().guid(),
  corpusRevision: z.string().min(1),
  disposition: Disposition,
  summary: z.string(),
  proposedChanges: z.array(ProposedFileChange),
  impactedDocumentIds: z.array(z.string()),
  conflicts: z.array(
    z.object({
      existingDocumentId: z.string(),
      explanation: z.string(),
      proposedStatus: z.enum(["DISPUTED", "SUPERSEDED", "UNCHANGED"]),
    }),
  ),
  probes: z.array(
    z.object({
      question: z.string(),
      criticality: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]),
      evidenceIds: z.array(z.string()).min(1),
    }),
  ),
  reviewContext: ReviewCompilationContext.optional(),
});
export type CompilationPlan = z.infer<typeof CompilationPlan>;

export * from "./contracts.js";
export * from "./grounding.js";
export * from "./knowledge-profile.js";
export * from "./openai-compatible.js";
export * from "./provider-registry.js";
export * from "./model-role-runtime.js";
export * from "./version-family.js";
