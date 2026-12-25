import { z } from "zod";

export const CodeGraphNodeKind = z.enum([
  "REPOSITORY",
  "MODULE",
  "FILE",
  "CLASS",
  "INTERFACE",
  "FUNCTION",
  "METHOD",
  "TEST",
  "ROUTE",
  "CONFIG",
  "ADR_REF",
  "OTHER",
]);
export type CodeGraphNodeKind = z.infer<typeof CodeGraphNodeKind>;

export const CodeGraphRelation = z.enum([
  "CONTAINS",
  "CALLS",
  "IMPORTS",
  "INHERITS",
  "IMPLEMENTS",
  "REFERENCES",
  "TESTS",
  "ROUTES_TO",
  "RATIONALE_REF",
]);
export type CodeGraphRelation = z.infer<typeof CodeGraphRelation>;

export const CodeGraphEdgeDerivation = z.enum([
  "EXTRACTED",
  "STATICALLY_RESOLVED",
]);
export type CodeGraphEdgeDerivation = z.infer<typeof CodeGraphEdgeDerivation>;

export const CodeLocator = z
  .object({
    repository: z.string().min(1).max(2048),
    commitSha: z.string().regex(/^[a-f0-9]{40}$/i),
    path: z.string().min(1).max(4096),
    lineStart: z.number().int().positive().optional(),
    lineEnd: z.number().int().positive().optional(),
    symbol: z.string().min(1).max(1024).optional(),
    qualifiedName: z.string().min(1).max(2048).optional(),
    contentHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .superRefine((value, context) => {
    if (
      value.lineStart !== undefined &&
      value.lineEnd !== undefined &&
      value.lineEnd < value.lineStart
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["lineEnd"],
        message: "lineEnd must be greater than or equal to lineStart",
      });
    }
  });
export type CodeLocator = z.infer<typeof CodeLocator>;

export const CodeGraphNode = z.object({
  id: z.string().min(1).max(256),
  kind: CodeGraphNodeKind,
  name: z.string().min(1).max(1024),
  qualifiedName: z.string().min(1).max(2048).optional(),
  signature: z.string().min(1).max(4096).optional(),
  language: z.string().min(1).max(120).optional(),
  path: z.string().min(1).max(4096),
  lineStart: z.number().int().positive().optional(),
  lineEnd: z.number().int().positive().optional(),
  contentHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  extensions: z.record(z.string(), z.unknown()).optional(),
});
export type CodeGraphNode = z.infer<typeof CodeGraphNode>;

export const CodeGraphEdge = z.object({
  id: z.string().min(1).max(256),
  sourceId: z.string().min(1).max(256),
  targetId: z.string().min(1).max(256),
  relation: CodeGraphRelation,
  derivation: CodeGraphEdgeDerivation,
  locator: CodeLocator.optional(),
  extensions: z.record(z.string(), z.unknown()).optional(),
});
export type CodeGraphEdge = z.infer<typeof CodeGraphEdge>;

export const CodeGraphWarning = z.object({
  code: z.string().min(1).max(160),
  message: z.string().min(1).max(4096),
  path: z.string().min(1).max(4096).optional(),
  extensions: z.record(z.string(), z.unknown()).optional(),
});
export type CodeGraphWarning = z.infer<typeof CodeGraphWarning>;

export const CodeGraphArtifact = z.object({
  schemaVersion: z.literal(1),
  repository: z.string().min(1).max(2048),
  commitSha: z.string().regex(/^[a-f0-9]{40}$/i),
  provider: z.string().min(1).max(160),
  providerVersion: z.string().min(1).max(160),
  configurationHash: z.string().regex(/^[a-f0-9]{64}$/),
  generatedAt: z.string().datetime(),
  languages: z.array(z.string().min(1).max(120)).max(128),
  nodes: z.array(CodeGraphNode),
  edges: z.array(CodeGraphEdge),
  warnings: z.array(CodeGraphWarning),
  extensions: z.record(z.string(), z.unknown()).optional(),
});
export type CodeGraphArtifact = z.infer<typeof CodeGraphArtifact>;

export interface ProjectCodeGraphIdentity {
  repository: string;
  scopeId: string;
  authorizationPathPrefix: string;
}

/** How the code of a project is named in the federated graph. */
export function projectCodeGraphIdentity(
  vaultId: string,
  slug: string,
): ProjectCodeGraphIdentity {
  const vault = vaultId.trim().toLowerCase();
  const project = slug.trim().toLowerCase();
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      vault,
    )
  ) {
    throw new Error("CODE_GRAPH_VAULT_ID_INVALID");
  }
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(project)) {
    throw new Error("CODE_GRAPH_PROJECT_SLUG_INVALID");
  }
  return {
    repository: `akp-project:${vault}:${project}`,
    scopeId: `project:${vault}:${project}`,
    authorizationPathPrefix: `projects/${project}`,
  };
}
