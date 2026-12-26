/** What the API answers: words that repeat are listed once, in `terms`. */
export interface WholeGraphAnswer {
  asOf: string | null;
  terms: Partial<Record<Term, string[]>>;
  nodes: Array<
    [
      id: string,
      title: string,
      path: string | null,
      source: number,
      domain: number,
      kind: number,
      lifecycle: number,
      trust: number,
      freshness: number,
    ]
  >;
  edges: Array<
    [from: number, to: number, relation: number, derivation: number]
  >;
}
type Term =
  | "source"
  | "domain"
  | "kind"
  | "lifecycle"
  | "trust"
  | "freshness"
  | "relation"
  | "derivation";

export interface GraphNode {
  /** Its place in the graph, by which relations name it. */
  at: number;
  id: string;
  title: string;
  path: string | null;
  /** The repository a part of the code is in. */
  repository: string | null;
  source: string;
  domain: string;
  kind: string;
  lifecycle: string;
  trust: string;
  freshness: string;
}

export interface WholeGraph {
  asOf: string | null;
  nodes: GraphNode[];
  relations: readonly string[];
  derivations: readonly string[];
  /** The ends of each relation and what it is, by its place. */
  from: Int32Array;
  to: Int32Array;
  relation: Int32Array;
  derivation: Int32Array;
  /** Relations of each element: `touching[start[n]..start[n + 1]]`. */
  start: Int32Array;
  touching: Int32Array;
}

/** "index.ts" says nothing on its own: "retrieval/index.ts". */
export function distinctName(title: string, path?: string | null): string {
  if (!path || !/^(?:index|main|mod|page|route|__init__)\.\w+$/u.test(title))
    return title;
  const folder = path
    .split("/")
    .slice(0, -1)
    .filter((part) => !["src", "lib"].includes(part))
    .at(-1);
  return folder ? `${folder}/${title}` : title;
}

export function readWholeGraph(answer: WholeGraphAnswer): WholeGraph {
  const { terms, nodes, edges } = answer;
  const word = (list: Term, place: number) => terms[list]?.[place] ?? "";
  const start = new Int32Array(nodes.length + 1);
  const count = edges.length;
  const [from, to, relation, derivation] = [
    new Int32Array(count),
    new Int32Array(count),
    new Int32Array(count),
    new Int32Array(count),
  ];
  edges.forEach((edge, index) => {
    [from[index], to[index], relation[index], derivation[index]] = edge;
    start[edge[0] + 1]! += 1;
    if (edge[1] !== edge[0]) start[edge[1] + 1]! += 1;
  });
  for (let at = 0; at < nodes.length; at += 1) start[at + 1]! += start[at]!;
  const next = start.slice();
  const touching = new Int32Array(start[nodes.length]!);
  for (let index = 0; index < count; index += 1) {
    touching[next[from[index]!]!++] = index;
    if (to[index] !== from[index]) touching[next[to[index]!]!++] = index;
  }
  return {
    asOf: answer.asOf,
    nodes: nodes.map((node, at) => ({
      at,
      id: node[0],
      title: distinctName(node[1], node[2]),
      path: node[2],
      repository:
        word("source", node[3]) === "FEDERATED"
          ? (/^projects\/([^/]+)\//u.exec(node[2] ?? "")?.[1] ?? null)
          : null,
      source: word("source", node[3]),
      domain: word("domain", node[4]),
      kind: word("kind", node[5]),
      lifecycle: word("lifecycle", node[6]),
      trust: word("trust", node[7]),
      freshness: word("freshness", node[8]),
    })),
    relations: terms.relation ?? [],
    derivations: terms.derivation ?? [],
    from,
    to,
    relation,
    derivation,
    start,
    touching,
  };
}

/** The places of the relations of an element. */
export const relationsOf = (graph: WholeGraph, at: number): Int32Array =>
  graph.touching.subarray(graph.start[at]!, graph.start[at + 1]!);

export const degreeOf = (graph: WholeGraph, at: number): number =>
  graph.start[at + 1]! - graph.start[at]!;

type Seen = (relation: number) => boolean;

/** The shortest way following relations as they go; null when there is none. */
export function shortestPath(
  graph: WholeGraph,
  from: number,
  to: number,
  seen: Seen,
): number[] | null {
  const by = new Map<number, number>([[from, -1]]);
  let frontier = [from];
  while (frontier.length && !by.has(to)) {
    const next: number[] = [];
    for (const at of frontier)
      for (const relation of relationsOf(graph, at)) {
        const other = graph.to[relation]!;
        if (graph.from[relation] !== at || by.has(other) || !seen(relation))
          continue;
        by.set(other, relation);
        next.push(other);
      }
    frontier = next;
  }
  if (!by.has(to)) return null;
  const way: number[] = [];
  for (let at = to; at !== from; at = graph.from[way[0]!]!)
    way.unshift(by.get(at)!);
  return way;
}

/** What is reached from an element in so many steps, the closest first. */
export function reachedFrom(
  graph: WholeGraph,
  from: number,
  steps: number,
  seen: Seen,
): number[] {
  const found = new Set([from]);
  let frontier = [from];
  for (let step = 0; step < steps && frontier.length; step += 1) {
    const next: number[] = [];
    for (const at of frontier)
      for (const relation of relationsOf(graph, at)) {
        const other = graph.to[relation]!;
        if (graph.from[relation] !== at || found.has(other) || !seen(relation))
          continue;
        found.add(other);
        next.push(other);
      }
    frontier = next;
  }
  return [...found].slice(1);
}

/** Families a person tells apart at a glance, not every kind there is. */
export const FAMILIES = [
  "document",
  "entity",
  "file",
  "function",
  "class",
  "test",
  "other",
] as const;
export type Family = (typeof FAMILIES)[number];

export function familyOf({ source, kind }: GraphNode): Family {
  if (source === "KNOWLEDGE") return "document";
  if (source === "ENTITY") return "entity";
  const known = kind.toUpperCase();
  if (known === "FILE" || known === "MODULE") return "file";
  if (known === "FUNCTION" || known === "METHOD") return "function";
  if (known === "CLASS" || known === "INTERFACE") return "class";
  return known === "TEST" ? "test" : "other";
}

/** Which names can be written without one falling on another, in order. */
export function namesThatFit(
  names: ReadonlyArray<{ id: number; x: number; y: number; width: number }>,
  high = 15,
): Set<number> {
  // In rows of the height of a name, so that each looks only at its own.
  const rows = new Map<
    number,
    Array<[left: number, right: number, y: number]>
  >();
  const fit = new Set<number>();
  for (const { id, x, y, width } of names) {
    const [left, right] = [x - width / 2 - 3, x + width / 2 + 3];
    const row = Math.floor(y / high);
    const near = [row - 1, row, row + 1].flatMap((one) => rows.get(one) ?? []);
    if (
      near.some(
        ([l, r, other]) => left < r && right > l && Math.abs(other - y) < high,
      )
    )
      continue;
    rows.set(row, [...(rows.get(row) ?? []), [left, right, y]]);
    fit.add(id);
  }
  return fit;
}
