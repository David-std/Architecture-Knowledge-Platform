import { describe, expect, it } from "vitest";
import type { CodeMap, MapFile, MapSymbol } from "@akp/code-map/server";
import { CodeGraphArtifact } from "@akp/contracts";
import { codeGraphFromMap, codeGraphProjection } from "../src/index.js";

const file = (path: string, language = "TypeScript"): MapFile => ({
  path,
  module: ".",
  language,
  lines: 20,
  test: path.includes(".test."),
  hash: "f",
  libraries: [],
  rank: 1,
});
const symbol = (
  id: string,
  kind: MapSymbol["kind"],
  owner?: string,
): MapSymbol => ({
  id,
  file: id.split("#")[0]!,
  name: id.split("#")[1]!,
  kind,
  line: 3,
  end: 9,
  exported: true,
  hash: "s",
  rank: 1,
  ...(owner ? { owner } : {}),
});
const map: CodeMap = {
  version: 1,
  repository: "shop",
  commit: "a".repeat(40),
  dirty: false,
  languages: [
    { name: "TypeScript", files: 3, lines: 60, reading: "types" },
    { name: "Ruby", files: 1, lines: 20, reading: "names" },
  ],
  technologies: [],
  modules: [],
  files: [
    file("src/store.ts"),
    file("src/main.ts"),
    file("src/main.test.ts"),
    file("tools/seed.rb", "Ruby"),
  ],
  symbols: [
    symbol("src/store.ts#Store", "interface"),
    symbol("src/store.ts#Store.put", "contract", "src/store.ts#Store"),
    symbol("src/store.ts#Kept", "class"),
    symbol("src/store.ts#Kept.put", "method", "src/store.ts#Kept"),
    symbol("src/main.ts#start", "function"),
    symbol("src/main.test.ts#fake", "const"),
    symbol("tools/seed.rb#seed", "function"),
  ],
  edges: [
    ["src/main.ts", "src/store.ts", "imports"],
    ["src/main.ts#start", "src/store.ts#Store.put", "calls"],
    ["src/main.ts#start", "src/store.ts#Store", "uses"],
    ["src/store.ts#Kept", "src/store.ts#Store", "implements"],
    ["src/main.test.ts", "src/main.ts#start", "calls"],
    ["src/main.test.ts", "src/main.ts#start", "uses"],
    ["src/main.test.ts", "src/main.test.ts#fake", "uses"],
    ["tools/seed.rb#seed", "src/main.ts#start", "extends"],
  ].map(([from, to, kind]) => ({
    from: from!,
    to: to!,
    kind: kind as CodeMap["edges"][number]["kind"],
    lines: [4, 7],
  })),
  gaps: ["Ruby is read by names."],
};
const identity = {
  repository: "akp-project:vault:shop",
  buildHash: "b".repeat(64),
  madeAt: new Date("2026-12-23T00:00:00.000Z"),
};
const relations = (artifact: CodeGraphArtifact) =>
  artifact.edges.map(
    ({ sourceId, relation, targetId }) => `${sourceId} ${relation} ${targetId}`,
  );

describe("the code graph of a map", () => {
  const artifact = codeGraphFromMap(map, identity);

  it("fits the graph contract and is the same every time", () => {
    expect(CodeGraphArtifact.parse(artifact)).toEqual(artifact);
    expect(codeGraphFromMap(map, identity)).toEqual(artifact);
  });

  it("gives each file and symbol its kind", () => {
    expect(
      Object.fromEntries(artifact.nodes.map(({ id, kind }) => [id, kind])),
    ).toEqual({
      "src/store.ts": "FILE",
      "src/main.ts": "FILE",
      "src/main.test.ts": "TEST",
      "tools/seed.rb": "FILE",
      "src/store.ts#Store": "INTERFACE",
      "src/store.ts#Store.put": "METHOD",
      "src/store.ts#Kept": "CLASS",
      "src/store.ts#Kept.put": "METHOD",
      "src/main.ts#start": "FUNCTION",
      "src/main.test.ts#fake": "OTHER",
      "tools/seed.rb#seed": "FUNCTION",
    });
    expect(
      artifact.nodes.find(({ id }) => id === "src/store.ts#Kept.put"),
    ).toMatchObject({ name: "put", qualifiedName: "Kept.put", lineStart: 3 });
  });

  it("says who holds what, who uses it and which tests reach it", () => {
    expect(relations(artifact).sort()).toEqual(
      [
        "src/store.ts CONTAINS src/store.ts#Store",
        "src/store.ts#Store CONTAINS src/store.ts#Store.put",
        "src/store.ts CONTAINS src/store.ts#Kept",
        "src/store.ts#Kept CONTAINS src/store.ts#Kept.put",
        "src/main.ts CONTAINS src/main.ts#start",
        "src/main.test.ts CONTAINS src/main.test.ts#fake",
        "tools/seed.rb CONTAINS tools/seed.rb#seed",
        "src/main.ts IMPORTS src/store.ts",
        "src/main.ts#start CALLS src/store.ts#Store.put",
        "src/main.ts#start REFERENCES src/store.ts#Store",
        "src/store.ts#Kept IMPLEMENTS src/store.ts#Store",
        "src/main.test.ts TESTS src/main.ts#start",
        "src/main.test.ts REFERENCES src/main.test.ts#fake",
        "tools/seed.rb#seed INHERITS src/main.ts#start",
      ].sort(),
    );
  });

  it("claims resolved types only for languages read with them", () => {
    const of = (source: string) =>
      new Set(
        artifact.edges
          .filter(({ sourceId }) => sourceId.startsWith(source))
          .map(({ derivation }) => derivation),
      );
    expect([...of("src/")]).toEqual(["STATICALLY_RESOLVED"]);
    expect([...of("tools/")]).toEqual(["EXTRACTED"]);
    expect(artifact.warnings).toEqual([
      { code: "CODE_MAP_GAP", message: "Ruby is read by names." },
    ]);
  });

  it("shortens an id that the contract would refuse", () => {
    const long = `src/${"deep/".repeat(60)}file.ts`;
    const graph = codeGraphFromMap(
      {
        ...map,
        files: [file(long)],
        symbols: [symbol(`${long}#run`, "function")],
        edges: [],
      },
      identity,
    );
    expect(CodeGraphArtifact.safeParse(graph).success).toBe(true);
    expect(graph.edges[0]).toMatchObject({
      sourceId: graph.nodes[0]!.id,
      targetId: graph.nodes[1]!.id,
    });
  });

  it("projects under the path of its project", () => {
    const projection = codeGraphProjection({
      artifact,
      spaceId: "00000000-0000-0000-0000-000000000003",
      vaultId: "00000000-0000-0000-0000-000000000004",
      scopeId: "project:vault:shop",
      authorizationPathPrefix: "projects/shop",
    });
    expect(projection.revision).toBe(`${map.commit}:${identity.buildHash}`);
    expect(
      projection.nodes.every(({ authorizationPath }) =>
        authorizationPath?.startsWith("projects/shop/"),
      ),
    ).toBe(true);
  });
});
