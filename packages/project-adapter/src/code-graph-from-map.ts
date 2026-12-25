import { createHash } from "node:crypto";
import type { CodeMap, EdgeKind, SymbolKind } from "@akp/code-map/server";
import type {
  CodeGraphArtifact,
  CodeGraphEdge,
  CodeGraphNode,
  CodeGraphRelation,
} from "@akp/contracts";

const NODE_KINDS: Record<SymbolKind, CodeGraphNode["kind"]> = {
  function: "FUNCTION",
  class: "CLASS",
  interface: "INTERFACE",
  method: "METHOD",
  contract: "METHOD",
  type: "OTHER",
  enum: "OTHER",
  const: "OTHER",
};
const RELATIONS: Record<EdgeKind, CodeGraphRelation> = {
  calls: "CALLS",
  uses: "REFERENCES",
  imports: "IMPORTS",
  extends: "INHERITS",
  implements: "IMPLEMENTS",
};

const sha256 = (value: string): string =>
  createHash("sha256").update(value).digest("hex");
/** Ids are readable while they fit in the limit of the graph contract. */
const nodeId = (id: string): string => (id.length <= 256 ? id : sha256(id));

export interface CodeMapGraphIdentity {
  repository: string;
  /** Tells apart two maps of one commit, and one map put in use twice. */
  buildHash: string;
  madeAt: Date;
}

/** A map of a repository in the terms of the federated graph. */
export function codeGraphFromMap(
  map: CodeMap,
  identity: CodeMapGraphIdentity,
): CodeGraphArtifact {
  const files = new Map(map.files.map((file) => [file.path, file]));
  const symbols = new Map(map.symbols.map((symbol) => [symbol.id, symbol]));
  const readByTypes = new Set(
    map.languages
      .filter(({ reading }) => reading === "types")
      .map(({ name }) => name),
  );
  const fileOf = (id: string) => files.get(symbols.get(id)?.file ?? id);
  const nodes: CodeGraphNode[] = [
    ...map.files.map((file): CodeGraphNode => ({
      id: nodeId(file.path),
      kind: file.test ? "TEST" : "FILE",
      name: file.path.split("/").at(-1)!,
      qualifiedName: file.path,
      language: file.language,
      path: file.path,
    })),
    ...map.symbols.map((symbol): CodeGraphNode => {
      const language = files.get(symbol.file)?.language;
      return {
        id: nodeId(symbol.id),
        kind: NODE_KINDS[symbol.kind],
        name: symbol.name.split(".").at(-1)!,
        qualifiedName: symbol.name,
        ...(symbol.signature ? { signature: symbol.signature } : {}),
        ...(language ? { language } : {}),
        path: symbol.file,
        lineStart: symbol.line,
        lineEnd: symbol.end,
      };
    }),
  ];
  const edges = new Map<string, CodeGraphEdge>();
  const join = (
    from: string,
    to: string,
    relation: CodeGraphRelation,
    line?: number,
  ) => {
    const home = fileOf(from);
    if (!home || !fileOf(to) || from === to) return;
    const id = sha256(`${relation}\0${from}\0${to}`);
    if (edges.has(id)) return;
    edges.set(id, {
      id,
      sourceId: nodeId(from),
      targetId: nodeId(to),
      relation,
      derivation: readByTypes.has(home.language)
        ? "STATICALLY_RESOLVED"
        : "EXTRACTED",
      locator: {
        repository: identity.repository,
        commitSha: map.commit,
        path: home.path,
        ...(line ? { lineStart: line } : {}),
      },
    });
  };
  for (const symbol of map.symbols)
    join(symbol.owner ?? symbol.file, symbol.id, "CONTAINS", symbol.line);
  for (const { from, to, kind, lines } of map.edges) {
    const tests =
      (kind === "calls" || kind === "uses") &&
      fileOf(from)?.test &&
      !fileOf(to)?.test;
    join(from, to, tests ? "TESTS" : RELATIONS[kind], lines[0]);
  }
  return {
    schemaVersion: 1,
    repository: identity.repository,
    commitSha: map.commit,
    provider: "akp-code-map",
    providerVersion: String(map.version),
    configurationHash: identity.buildHash,
    generatedAt: identity.madeAt.toISOString(),
    languages: map.languages.map(({ name }) => name),
    nodes,
    edges: [...edges.values()],
    warnings: map.gaps.map((gap) => ({
      code: "CODE_MAP_GAP",
      message: gap.slice(0, 4096),
    })),
  };
}
