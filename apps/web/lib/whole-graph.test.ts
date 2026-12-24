import { describe, expect, it } from "vitest";
import {
  degreeOf,
  distinctName,
  familyOf,
  namesThatFit,
  reachedFrom,
  readWholeGraph,
  relationsOf,
  shortestPath,
} from "./whole-graph";

const node = (id: string, kind: number, source = 0) =>
  [id, id, null, source, 0, kind, 0, 0, 0] as [
    string,
    string,
    null,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
/** a → b → c, a → c by another relation, d on its own, b uses itself. */
const graph = readWholeGraph({
  asOf: null,
  terms: {
    source: ["FEDERATED", "KNOWLEDGE", "ENTITY"],
    kind: ["FILE", "METHOD", "rule"],
    relation: ["calls", "imports"],
    derivation: ["STATICALLY_RESOLVED"],
  },
  nodes: [node("a", 0), node("b", 1), node("c", 1), node("d", 2, 1)],
  edges: [
    [0, 1, 0, 0],
    [1, 2, 0, 0],
    [0, 2, 1, 0],
    [1, 1, 0, 0],
  ],
});
const all = () => true;

describe("the whole graph", () => {
  it("knows the relations of each element, each one once", () => {
    expect([0, 1, 2, 3].map((at) => degreeOf(graph, at))).toEqual([2, 3, 2, 0]);
    expect([...relationsOf(graph, 2)]).toEqual([1, 2]);
  });

  it("finds the shortest way there is with what is seen", () => {
    expect(shortestPath(graph, 0, 2, all)).toEqual([2]);
    expect(shortestPath(graph, 0, 2, (one) => one !== 2)).toEqual([0, 1]);
    expect(shortestPath(graph, 2, 0, all)).toBeNull();
    expect(shortestPath(graph, 0, 3, all)).toBeNull();
  });

  it("says what is reached, step by step", () => {
    const calls = (one: number) => graph.relation[one] === 0;
    expect(reachedFrom(graph, 0, 1, calls)).toEqual([1]);
    expect(reachedFrom(graph, 0, 2, calls)).toEqual([1, 2]);
    expect(reachedFrom(graph, 3, 3, all)).toEqual([]);
  });

  it("tells documents from code", () => {
    expect(graph.nodes.map(familyOf)).toEqual([
      "file",
      "function",
      "function",
      "document",
    ]);
  });
});

describe("names", () => {
  it("tells apart the files that are all called the same", () => {
    expect(distinctName("index.ts", "packages/retrieval/src/index.ts")).toBe(
      "retrieval/index.ts",
    );
    expect(distinctName("auth.ts", "apps/api/src/auth.ts")).toBe("auth.ts");
    expect(distinctName("index.ts", "index.ts")).toBe("index.ts");
  });

  it("leaves out the one that would fall on another", () => {
    const fit = namesThatFit([
      { id: 1, x: 100, y: 100, width: 60 },
      { id: 2, x: 120, y: 105, width: 60 },
      { id: 3, x: 120, y: 130, width: 60 },
    ]);
    expect([...fit]).toEqual([1, 3]);
  });
});
