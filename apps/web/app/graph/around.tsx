"use client";
import { t } from "../../lib/i18n";

import { useState, type CSSProperties } from "react";
import { relationLabel } from "../../lib/knowledge-words";
import {
  degreeOf,
  relationsOf,
  type GraphNode,
  type WholeGraph,
} from "../../lib/whole-graph";
import { kindOf } from "./kind";

const FIRST = 8;
const CARD = 58;
const GAP = 10;
const WIDTH = 72;

interface Neighbour {
  node: GraphNode;
  types: string[];
  onPath: boolean;
}

/** What is at the other end of an element's relations, each one once. */
function neighbours(
  graph: WholeGraph,
  at: number,
  outward: boolean,
  seen: Uint8Array,
  path: ReadonlySet<number>,
): Neighbour[] {
  const found = new Map<number, Neighbour>();
  for (const relation of relationsOf(graph, at)) {
    const [own, other] = outward
      ? [graph.from[relation]!, graph.to[relation]!]
      : [graph.to[relation]!, graph.from[relation]!];
    if (own !== at || !seen[relation]) continue;
    const type = graph.relations[graph.relation[relation]!]!;
    const known = found.get(other) ?? {
      node: graph.nodes[other]!,
      types: [],
      onPath: false,
    };
    if (!known.types.includes(type)) known.types.push(type);
    known.onPath ||= path.has(relation);
    found.set(other, known);
  }
  return [...found.values()].sort(
    (left, right) =>
      Number(right.onPath) - Number(left.onPath) ||
      degreeOf(graph, right.node.at) - degreeOf(graph, left.node.at),
  );
}

/**
 * An element between what reaches it, at its left, and what it reaches, at
 * its right. Every card is a step: it becomes the one in the middle.
 */
export function Around({
  graph,
  at,
  seen,
  path,
  onChoose,
}: {
  graph: WholeGraph;
  at: number;
  seen: Uint8Array;
  path: ReadonlySet<number>;
  onChoose: (at: number) => void;
}) {
  const node = graph.nodes[at]!;
  const [every, setEvery] = useState<number | null>(null);
  const most = every === at ? Infinity : FIRST;
  const incoming = neighbours(graph, at, false, seen, path);
  const outgoing = neighbours(graph, at, true, seen, path);
  const rows = Math.min(most, Math.max(incoming.length, outgoing.length, 1));
  const height = Math.max(rows * (CARD + GAP) - GAP, 96);
  const left =
    Math.max(0, incoming.length - FIRST) + Math.max(0, outgoing.length - FIRST);

  const side = (items: Neighbour[], title: string, none: string) => (
    <div className="around-side">
      <h3>
        {title} <span className="count">{items.length}</span>
      </h3>
      {items.length ? (
        <ul>
          {items.slice(0, most).map((item) => (
            <li key={item.node.id}>
              <button
                type="button"
                className={item.onPath ? "is-path" : undefined}
                title={item.node.path ?? item.node.title}
                onClick={() => onChoose(item.node.at)}
              >
                <span>{item.types.map(relationLabel).join(", ")}</span>
                <strong>{item.node.title}</strong>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">{none}</p>
      )}
    </div>
  );
  const links = (items: Neighbour[], inward: boolean) => {
    const shown = items.slice(0, most);
    const top = (height - (shown.length * (CARD + GAP) - GAP)) / 2 + CARD / 2;
    const middle = height / 2;
    const bend = WIDTH / 2;
    return (
      <svg
        className="around-links"
        width={WIDTH}
        height={height}
        viewBox={`0 0 ${WIDTH} ${height}`}
        aria-hidden="true"
      >
        {shown.map((item, index) => {
          const y = top + index * (CARD + GAP);
          const [from, to] = inward ? [y, middle] : [middle, y];
          return (
            <path
              key={item.node.id}
              className={item.onPath ? "is-path" : undefined}
              d={`M0 ${from}C${bend} ${from} ${bend} ${to} ${WIDTH - 1} ${to}`}
            />
          );
        })}
        {(inward
          ? shown.length
            ? [middle]
            : []
          : shown.map((_, index) => top + index * (CARD + GAP))
        ).map((y) => (
          <path
            key={y}
            d={`M${WIDTH - 7} ${y - 4}L${WIDTH - 1} ${y}L${WIDTH - 7} ${y + 4}`}
          />
        ))}
      </svg>
    );
  };
  return (
    <div className="around-box">
      <div
        className="around"
        role="group"
        aria-label={t("Dibujo de las relaciones cercanas")}
        style={{ "--around-height": `${height}px` } as CSSProperties}
      >
        {side(incoming, t("Llegan a él"), t("Nada llega a él."))}
        {links(incoming, true)}
        <div className="around-middle">
          <div>
            <strong>{node.title}</strong>
            <span>{kindOf(node)}</span>
          </div>
        </div>
        {links(outgoing, false)}
        {side(outgoing, t("Salen de él"), t("Nada sale de él."))}
      </div>
      {left ? (
        <button
          type="button"
          className="button-quiet"
          onClick={() => setEvery(every === at ? null : at)}
        >
          {every === at ? t("Ver menos") : t`Ver los ${left} que faltan`}
        </button>
      ) : null}
    </div>
  );
}
