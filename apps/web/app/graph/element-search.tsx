"use client";
import { t } from "../../lib/i18n";

import { useDeferredValue, useId, useMemo, useState } from "react";
import {
  degreeOf,
  type GraphNode,
  type WholeGraph,
} from "../../lib/whole-graph";
import { kindOf } from "./kind";

const FOUND = 8;
const plain = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();

/** The elements whose name or place has these words, the most related first. */
export function searchElements(
  graph: WholeGraph,
  words: string,
  shown: Uint8Array,
): GraphNode[] {
  const wanted = plain(words).split(/\s+/u).filter(Boolean);
  const found = nodes(graph, shown);
  if (!wanted.length)
    return found.sort((a, b) => b.degree - a.degree).map(only);
  return found
    .filter(({ node: { title, path } }) => {
      const said = plain(`${title} ${path ?? ""}`);
      return wanted.every((word) => said.includes(word));
    })
    .map((one) => ({
      ...one,
      first: Number(plain(one.node.title).startsWith(wanted[0]!)),
    }))
    .sort((a, b) => b.first - a.first || b.degree - a.degree)
    .map(only);
}

const only = ({ node }: { node: GraphNode }) => node;
const nodes = (graph: WholeGraph, shown: Uint8Array) =>
  graph.nodes
    .filter(({ at }) => shown[at])
    .map((node) => ({ node, degree: degreeOf(graph, node.at) }));

/** One element among thousands, by writing part of its name. */
export function ElementSearch({
  graph,
  shown,
  label,
  chosen,
  disabled = false,
  onChoose,
}: {
  graph: WholeGraph;
  shown: Uint8Array;
  label: string;
  chosen: GraphNode | null;
  disabled?: boolean;
  onChoose: (at: number | null) => void;
}) {
  const id = useId();
  const [words, setWords] = useState("");
  const late = useDeferredValue(words);
  const found = useMemo(
    () => (late.trim() ? searchElements(graph, late, shown) : []),
    [graph, late, shown],
  );
  return (
    <div className="element-search">
      <label htmlFor={id}>{label}</label>
      {chosen ? (
        <p>
          <strong>{chosen.title}</strong>
          <button
            type="button"
            className="button-quiet"
            onClick={() => onChoose(null)}
          >
            {t("Quitar")}
          </button>
        </p>
      ) : (
        <input
          id={id}
          type="search"
          autoComplete="off"
          value={words}
          disabled={disabled}
          placeholder={t("Escribe parte de su nombre")}
          onChange={(event) => setWords(event.target.value)}
        />
      )}
      {!chosen && late.trim() ? (
        found.length ? (
          <ul>
            {found.slice(0, FOUND).map((node) => (
              <li key={node.id}>
                <button
                  type="button"
                  title={node.path ?? undefined}
                  onClick={() => {
                    setWords("");
                    onChoose(node.at);
                  }}
                >
                  {node.title} <small>{kindOf(node)}</small>
                </button>
              </li>
            ))}
            {found.length > FOUND ? (
              <li className="muted">
                {t`y ${found.length - FOUND} más: escribe algo más de su nombre`}
              </li>
            ) : null}
          </ul>
        ) : (
          <p className="muted" role="status">
            {t("Ningún elemento coincide")}.
          </p>
        )
      ) : null}
    </div>
  );
}
