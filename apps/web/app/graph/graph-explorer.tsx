"use client";
import { t } from "../../lib/i18n";

import { RawData } from "../components/raw-data";
import Link from "next/link";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import { Authority, Section, Status, TechDetails } from "../components/ui";
import { isReviewed, trustLabel } from "../../lib/answer";
import {
  derivationLabel,
  documentTypeLabel,
  domainLabel,
  elementKindLabel,
  relationLabel,
  validityState,
} from "../../lib/knowledge-words";
import { dateTimeLabel } from "../../lib/labels";
import { distinctName } from "../../lib/graph-layout";
import { Constellation } from "./constellation";

export interface GraphNode {
  id: string;
  entityId: string;
  nodeSource: "KNOWLEDGE" | "FEDERATED";
  graph_domain: string;
  scope_id: string;
  kind: string;
  canonical_key: string;
  vault_id: string;
  external_id?: string | null;
  path?: string;
  title: string;
  type: string;
  layer?: string;
  lifecycle: string;
  trust_tier: string;
  refresh_status: string;
  current_revision?: string;
  updated_at?: string;
  payload?: Record<string, unknown>;
}

export interface GraphEdge {
  id: string;
  entityId: string;
  edgeSource: "KNOWLEDGE" | "FEDERATED";
  from: string;
  to: string;
  type: string;
  weight?: number | null;
  owner_graph_domain: string;
  derivation?: string | null;
  confidence?: number | null;
  provenance?: unknown;
  provenance_revision?: string | null;
  source_ids?: unknown[];
  evidence_ids?: unknown[];
  locator_refs?: unknown[];
  support_set_id?: string | null;
  valid_from?: string | null;
  valid_to?: string | null;
  recorded_at?: string | null;
  assertion_lifecycle?: string | null;
  temporal_state?: string | null;
}

export interface OperatorGraph {
  scope: { vaultIds: string[] };
  asOf: string | null;
  truncated: boolean;
  nodes: GraphNode[];
  edges: GraphEdge[];
  byLayer: Array<{ graph_domain: string; nodes: number }>;
  byRelationType: Array<{ relation_type: string; edges: number }>;
  orphanDocuments: number;
}

const CATALOG_PAGE_SIZE = 10;
/** Cards drawn at each side; the list below has them all. */
const SIDE_LIMIT = 7;
const CARD = 58;
const CARD_GAP = 10;
const LINK_WIDTH = 72;

interface Neighbour {
  node: GraphNode;
  types: string[];
  onPath: boolean;
}

/** What is at the other end of an element's relations, each one once. */
function neighbours(
  id: string,
  side: "in" | "out",
  edges: readonly GraphEdge[],
  nodes: ReadonlyMap<string, GraphNode>,
  path: ReadonlySet<string>,
): Neighbour[] {
  const found = new Map<string, Neighbour>();
  for (const edge of edges) {
    if ((side === "in" ? edge.to : edge.from) !== id) continue;
    const node = nodes.get(side === "in" ? edge.from : edge.to);
    if (!node) continue;
    const known = found.get(node.id) ?? { node, types: [], onPath: false };
    if (!known.types.includes(edge.type)) known.types.push(edge.type);
    known.onPath ||= path.has(edge.id);
    found.set(node.id, known);
  }
  return [...found.values()].sort(
    (left, right) =>
      Number(right.onPath) - Number(left.onPath) ||
      left.node.title.localeCompare(right.node.title),
  );
}

function shortestPath(
  seed: string,
  target: string,
  edges: GraphEdge[],
): { nodes: Set<string>; edges: Set<string> } {
  if (!seed || !target) return { nodes: new Set(), edges: new Set() };
  if (seed === target) return { nodes: new Set([seed]), edges: new Set() };
  const outgoing = new Map<string, GraphEdge[]>();
  for (const edge of edges) {
    const list = outgoing.get(edge.from) ?? [];
    list.push(edge);
    outgoing.set(edge.from, list);
  }
  const queue = [seed];
  const parent = new Map<string, { node: string; edge: GraphEdge }>();
  const seen = new Set([seed]);
  while (queue.length) {
    const current = queue.shift()!;
    for (const edge of outgoing.get(current) ?? []) {
      if (seen.has(edge.to)) continue;
      seen.add(edge.to);
      parent.set(edge.to, { node: current, edge });
      if (edge.to === target) {
        const pathNodes = new Set<string>([target]);
        const pathEdges = new Set<string>();
        let cursor = target;
        while (cursor !== seed) {
          const step = parent.get(cursor);
          if (!step) break;
          pathNodes.add(step.node);
          pathEdges.add(step.edge.id);
          cursor = step.node;
        }
        return { nodes: pathNodes, edges: pathEdges };
      }
      queue.push(edge.to);
    }
  }
  return { nodes: new Set(), edges: new Set() };
}

function impactTraversal(
  seed: string,
  depth: number,
  edges: GraphEdge[],
): Set<string> {
  if (!seed) return new Set();
  const result = new Set<string>([seed]);
  let frontier = new Set<string>([seed]);
  for (let level = 0; level < depth; level += 1) {
    const next = new Set<string>();
    for (const edge of edges) {
      if (frontier.has(edge.from) && !result.has(edge.to)) {
        result.add(edge.to);
        next.add(edge.to);
      }
    }
    frontier = next;
    if (!frontier.size) break;
  }
  return result;
}

const never = () => () => undefined;
const PHONE = "(max-width: 760px)";
const onPhone = (changed: () => void) => {
  const query = window.matchMedia(PHONE);
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
};
export function GraphExplorer({
  graph: given,
  children,
}: {
  graph: OperatorGraph;
  /** What is on screen, above it. */
  children?: ReactNode;
}) {
  const graph = useMemo(
    () => ({
      ...given,
      nodes: given.nodes.map((node) => ({
        ...node,
        title: distinctName(node.title, node.path),
      })),
    }),
    [given],
  );
  const names = useMemo(
    () => new Map(graph.nodes.map((node) => [node.id, node.title])),
    [graph.nodes],
  );
  const layers = useMemo(
    () => [...new Set(graph.nodes.map((node) => node.graph_domain))].sort(),
    [graph.nodes],
  );
  const relationTypes = useMemo(
    () => [...new Set(graph.edges.map((edge) => edge.type))].sort(),
    [graph.edges],
  );
  const trustTiers = useMemo(
    () => [...new Set(graph.nodes.map((node) => node.trust_tier))].sort(),
    [graph.nodes],
  );
  const freshnessStates = useMemo(
    () => [...new Set(graph.nodes.map((node) => node.refresh_status))].sort(),
    [graph.nodes],
  );
  const [enabledLayers, setEnabledLayers] = useState<Set<string>>(
    () => new Set(layers),
  );
  const [enabledRelations, setEnabledRelations] = useState<Set<string>>(
    () => new Set(relationTypes),
  );
  const [trust, setTrust] = useState("ALL");
  const [freshness, setFreshness] = useState("ALL");
  const relationCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const edge of graph.edges)
      for (const id of new Set([edge.from, edge.to]))
        counts.set(id, (counts.get(id) ?? 0) + 1);
    return counts;
  }, [graph.edges]);
  const [selectedId, setSelectedId] = useState("");
  const [close, setClose] = useState(false);
  // Sines differ in their last digits between the server and a browser, and
  // the places come from many of them: only the browser draws it.
  const inBrowser = useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
  const phone = useSyncExternalStore(
    onPhone,
    () => window.matchMedia(PHONE).matches,
    () => false,
  );
  const [targetId, setTargetId] = useState("");
  const [impactDepth, setImpactDepth] = useState(1);
  const [catalogPage, setCatalogPage] = useState(1);
  const [catalogQuery, setCatalogQuery] = useState("");
  const filteredNodes = useMemo(
    () =>
      graph.nodes.filter(
        (node) =>
          enabledLayers.has(node.graph_domain) &&
          (trust === "ALL" || node.trust_tier === trust) &&
          (freshness === "ALL" || node.refresh_status === freshness),
      ),
    [graph.nodes, enabledLayers, trust, freshness],
  );
  const visibleNodeIds = useMemo(
    () => new Set(filteredNodes.map((node) => node.id)),
    [filteredNodes],
  );
  const filteredEdges = useMemo(
    () =>
      graph.edges.filter(
        (edge) =>
          enabledLayers.has(edge.owner_graph_domain) &&
          enabledRelations.has(edge.type) &&
          visibleNodeIds.has(edge.from) &&
          visibleNodeIds.has(edge.to),
      ),
    [graph.edges, enabledLayers, enabledRelations, visibleNodeIds],
  );
  const matchingCatalogNodes = filteredNodes.filter((node) =>
    `${node.title} ${node.external_id ?? ""} ${node.path ?? ""}`
      .toLocaleLowerCase()
      .includes(catalogQuery.toLocaleLowerCase().trim()),
  );
  const catalogPageCount = Math.max(
    1,
    Math.ceil(matchingCatalogNodes.length / CATALOG_PAGE_SIZE),
  );
  const effectiveCatalogPage = Math.min(catalogPage, catalogPageCount);
  const catalogNodes = matchingCatalogNodes.slice(
    (effectiveCatalogPage - 1) * CATALOG_PAGE_SIZE,
    effectiveCatalogPage * CATALOG_PAGE_SIZE,
  );
  const selected = graph.nodes.find((node) => node.id === selectedId) ?? null;
  const path = useMemo(
    () => shortestPath(selectedId, targetId, filteredEdges),
    [selectedId, targetId, filteredEdges],
  );
  const impact = useMemo(
    () => impactTraversal(selectedId, impactDepth, filteredEdges),
    [selectedId, impactDepth, filteredEdges],
  );
  const pathEdges = useMemo(
    () => filteredEdges.filter((edge) => path.edges.has(edge.id)),
    [filteredEdges, path.edges],
  );
  const reached = filteredNodes.filter(
    (node) => node.id !== selectedId && impact.has(node.id),
  );
  const around = useMemo(() => {
    const byId = new Map(filteredNodes.map((node) => [node.id, node]));
    return {
      in: neighbours(selectedId, "in", filteredEdges, byId, path.edges),
      out: neighbours(selectedId, "out", filteredEdges, byId, path.edges),
    };
  }, [filteredNodes, filteredEdges, selectedId, path.edges]);
  const near = close || phone;
  const ownEdges = useMemo(
    () =>
      filteredEdges.filter(
        (edge) => edge.from === selectedId || edge.to === selectedId,
      ),
    [filteredEdges, selectedId],
  );
  const derivationSummary = useMemo(() => {
    const counts = new Map<string, number>();
    for (const edge of filteredEdges) {
      const key = derivationLabel(edge.derivation);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts.entries()].sort((left, right) => right[1] - left[1]);
  }, [filteredEdges]);

  // The list closes when an element is chosen: keep the keyboard beside it.
  const changeRef = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current && selectedId)
      changeRef.current?.focus({ preventScroll: true });
    opened.current = true;
  }, [selectedId]);

  function choose(id: string) {
    setSelectedId(id);
    if (id === targetId) setTargetId("");
  }

  function toggleLayer(layer: string) {
    setEnabledLayers((current) => {
      const next = new Set(current);
      if (next.has(layer)) next.delete(layer);
      else next.add(layer);
      return next;
    });
  }

  function toggleRelation(type: string) {
    setEnabledRelations((current) => {
      const next = new Set(current);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      return next;
    });
  }

  const filtered =
    enabledLayers.size < layers.length ||
    enabledRelations.size < relationTypes.length ||
    trust !== "ALL" ||
    freshness !== "ALL";

  return (
    <div
      className={
        graph.edges.length ? "columns graph" : "columns graph is-plain"
      }
    >
      <div className="graph-main">
        {children}
        {/* Over the drawing it would move it under the pointer. */}
        {selected && (near || !filteredEdges.length) ? (
          <p className="graph-from">
            <span>
              {t("Punto de partida: ")}
              <strong>{selected.title}</strong>
            </span>
            <button
              type="button"
              ref={changeRef}
              onClick={() => {
                setSelectedId("");
                setTargetId("");
                setClose(false);
              }}
            >
              {t("Elegir otro")}
            </button>
          </p>
        ) : null}
        {filteredEdges.length && !phone ? (
          <div className="view-switch" role="group" aria-label={t("Cómo verlo")}>
            <button
              type="button"
              aria-pressed={!near}
              onClick={() => setClose(false)}
            >
              {t("En conjunto")}
            </button>
            <button
              type="button"
              aria-pressed={near}
              onClick={() => {
                setClose(true);
                // Something has to be in the middle: what has most relations.
                if (!selectedId)
                  setSelectedId(
                    filteredNodes.reduce((most, node) =>
                      (relationCounts.get(node.id) ?? 0) >
                      (relationCounts.get(most.id) ?? 0)
                        ? node
                        : most,
                    ).id,
                  );
              }}
            >
              {t("De cerca")}
            </button>
          </div>
        ) : null}
        {!near && filteredEdges.length ? (
          inBrowser ? (
            <Constellation
              nodes={filteredNodes}
              edges={filteredEdges}
              selected={selectedId || null}
              onSelect={(id) => setSelectedId(id ?? "")}
              onEnter={(id) => {
                choose(id);
                setClose(true);
              }}
            />
          ) : (
            <div className="stars">
              <svg aria-hidden="true" />
            </div>
          )
        ) : null}
        {near && selected && ownEdges.length ? (
          <Around
            node={selected}
            incoming={around.in}
            outgoing={around.out}
            onChoose={choose}
          />
        ) : null}
        {selected && targetId ? (
          <Section id="graph-path" title={t("Por qué están conectados")}>
            {pathEdges.length ? (
              <EdgeList edges={pathEdges} names={names} />
            ) : (
              <p>
                {t(
                  "No hay un camino en ese sentido con los filtros actuales. Prueba a partir del otro elemento.",
                )}
              </p>
            )}
          </Section>
        ) : null}
        {selected ? (
          <Section
            id="graph-relations"
            title={t`Relaciones de «${selected.title}»`}
            action={
              selected.nodeSource === "KNOWLEDGE" ? (
                <Link href={`/documents/${selected.entityId}`}>
                  {t("Abrir documento")}
                </Link>
              ) : null
            }
          >
            <SelectedElement node={selected} />
            {ownEdges.length ? (
              <EdgeList edges={ownEdges} names={names} onChoose={choose} />
            ) : (
              <p>
                {filtered
                  ? t("No tiene relaciones con los filtros actuales.")
                  : graph.asOf
                    ? t("En esa fecha no tenía relaciones registradas.")
                    : t(
                        "No tiene relaciones registradas. Aparecerán cuando un documento lo enlace o declare una relación con él.",
                      )}
              </p>
            )}
          </Section>
        ) : null}
        {selected ? null : (
          <Section
            id="graph-start"
            title={t("Elige por dónde empezar")}
            help={t(
              "Busca un documento o un elemento de código y verás con qué está relacionado.",
            )}
          >
            <div>
              <label className="graph-search">
                {t("Buscar por título, código o ruta")}
                <input
                  type="search"
                  value={catalogQuery}
                  onChange={(event) => {
                    setCatalogQuery(event.target.value);
                    setCatalogPage(1);
                  }}
                />
              </label>
              {catalogNodes.length ? (
                <>
                  <table className="stack-table graph-list">
                    <thead>
                      <tr>
                        <th>{t("Elemento")}</th>
                        <th>{t("Qué es")}</th>
                        <th>{t("Relaciones")}</th>
                        <th>{t("Vigencia")}</th>
                        <th>
                          <span className="visually-hidden">{t("Elegir")}</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {catalogNodes.map((node) => {
                        const validity = validityState(
                          node.lifecycle,
                          node.refresh_status,
                        );
                        return (
                          <tr key={node.id}>
                            <td data-label={t("Elemento")}>
                              <strong>{node.title}</strong>
                            </td>
                            <td data-label={t("Qué es")}>{kindOf(node)}</td>
                            <td data-label={t("Relaciones")}>
                              {relationCounts.get(node.id) ?? 0}
                            </td>
                            <td data-label={t("Vigencia")}>
                              <Status tone={validity.tone}>
                                {validity.label}
                              </Status>
                            </td>
                            <td data-label="">
                              <button
                                type="button"
                                aria-label={t`Seleccionar: ${node.title}`}
                                onClick={() => choose(node.id)}
                              >
                                {t("Seleccionar")}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  <div className="pager">
                    <button
                      type="button"
                      disabled={effectiveCatalogPage <= 1}
                      onClick={() =>
                        setCatalogPage(Math.max(1, effectiveCatalogPage - 1))
                      }
                    >
                      {t("Anterior")}
                    </button>
                    <span>
                      {matchingCatalogNodes.length}{" "}
                      {matchingCatalogNodes.length === 1
                        ? t("elemento")
                        : t("elementos")}
                      {t(", página ")}
                      {effectiveCatalogPage}
                      {t(" de ")}
                      {catalogPageCount}
                    </span>
                    <button
                      type="button"
                      disabled={effectiveCatalogPage >= catalogPageCount}
                      onClick={() =>
                        setCatalogPage(
                          Math.min(catalogPageCount, effectiveCatalogPage + 1),
                        )
                      }
                    >
                      {t("Siguiente")}
                    </button>
                  </div>
                </>
              ) : (
                <p role="status">
                  {t("Ningún elemento coincide")}
                  {filtered
                    ? t(" con la búsqueda y los filtros")
                    : t(" con la búsqueda")}
                  .
                </p>
              )}
            </div>
          </Section>
        )}
      </div>
      <aside className="graph-side aside" aria-label={t("Controles")}>
        {graph.edges.length ? (
          <fieldset>
            <legend>{t("Camino hasta otro elemento")}</legend>
            <label>
              {t("Hasta dónde")}
              <select
                value={targetId}
                onChange={(event) => setTargetId(event.target.value)}
                disabled={!selected}
              >
                <option value="">{t("Sin destino")}</option>
                {filteredNodes
                  .filter((node) => node.id !== selectedId)
                  .map((node) => (
                    <option key={node.id} value={node.id}>
                      {node.title}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              {t("Hasta cuántos pasos se sigue el efecto")}
              <select
                value={impactDepth}
                onChange={(event) => setImpactDepth(Number(event.target.value))}
              >
                {[1, 2, 3].map((depth) => (
                  <option key={depth} value={depth}>
                    {depth}
                  </option>
                ))}
              </select>
            </label>
            <p role="status">
              {!selected
                ? t("Primero elige un elemento de partida.")
                : targetId
                  ? path.nodes.size
                    ? t`Hay un camino que pasa por ${path.nodes.size} elementos.`
                    : t(
                        "No hay un camino desde el elemento de partida hasta el destino con lo que se ve.",
                      )
                  : t`Desde el elemento de partida se llega a ${impact.size - 1} ${impact.size === 2 ? t("elemento") : t("elementos")}.`}
            </p>
            {selected && !targetId && reached.length ? (
              <ul className="graph-reached">
                {reached.slice(0, 8).map((node) => (
                  <li key={node.id}>
                    <button type="button" onClick={() => choose(node.id)}>
                      {node.title}
                    </button>
                  </li>
                ))}
                {reached.length > 8 ? (
                  <li className="muted">{t`y ${reached.length - 8} más`}</li>
                ) : null}
              </ul>
            ) : null}
          </fieldset>
        ) : null}
        <details className="graph-advanced-controls">
          <summary>
            {t("Filtrar lo que se ve")}
            {filtered ? t(" (hay filtros puestos)") : ""}
          </summary>
          <div className="graph-tools">
            <fieldset>
              <legend>{t("Qué elementos se ven")}</legend>
              <label>
                {t("Revisión")}
                <select
                  value={trust}
                  onChange={(event) => setTrust(event.target.value)}
                >
                  <option value="ALL">{t("Todos")}</option>
                  {trustTiers.map((tier) => (
                    <option key={tier} value={tier}>
                      {tier === "DERIVED"
                        ? t("Obtenido automáticamente")
                        : trustLabel(tier)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t("Vigencia")}
                <select
                  value={freshness}
                  onChange={(event) => setFreshness(event.target.value)}
                >
                  <option value="ALL">{t("Todos")}</option>
                  {freshnessStates.map((state) => (
                    <option key={state} value={state}>
                      {validityState("ACTIVE", state).label} ({state})
                    </option>
                  ))}
                </select>
              </label>
              {layers.map((layer) => (
                <label key={layer}>
                  <input
                    type="checkbox"
                    checked={enabledLayers.has(layer)}
                    onChange={() => toggleLayer(layer)}
                  />
                  {domainLabel(layer)}
                </label>
              ))}
            </fieldset>
            <fieldset>
              <legend>{t("Qué relaciones se ven")}</legend>
              {relationTypes.length ? (
                relationTypes.map((type) => (
                  <label key={type}>
                    <input
                      type="checkbox"
                      checked={enabledRelations.has(type)}
                      onChange={() => toggleRelation(type)}
                    />
                    {relationLabel(type)}
                  </label>
                ))
              ) : (
                <p className="muted">{t("No hay relaciones que filtrar.")}</p>
              )}
              {derivationSummary.length ? (
                <>
                  <p className="muted">{t("De dónde salen las que se ven:")}</p>
                  <ul className="muted">
                    {derivationSummary.map(([derivation, count]) => (
                      <li key={derivation}>
                        {derivation}: {count}
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
            </fieldset>
          </div>
        </details>
      </aside>
    </div>
  );
}

/**
 * An element between what reaches it, at its left, and what it reaches, at
 * its right. Every card is a step: it becomes the one in the middle.
 */
function Around({
  node,
  incoming,
  outgoing,
  onChoose,
}: {
  node: GraphNode;
  incoming: Neighbour[];
  outgoing: Neighbour[];
  onChoose: (id: string) => void;
}) {
  const rows = Math.min(
    SIDE_LIMIT,
    Math.max(incoming.length, outgoing.length, 1),
  );
  const height = Math.max(rows * (CARD + CARD_GAP) - CARD_GAP, 96);
  const side = (items: Neighbour[], title: string, none: string) => (
    <div className="around-side">
      <h3>
        {title} <span className="count">{items.length}</span>
      </h3>
      {items.length ? (
        <ul>
          {items.slice(0, SIDE_LIMIT).map((item) => (
            <li key={item.node.id}>
              <button
                type="button"
                className={item.onPath ? "is-path" : undefined}
                title={item.node.title}
                onClick={() => onChoose(item.node.id)}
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
      {items.length > SIDE_LIMIT ? (
        <p className="muted around-more">
          {t`y ${items.length - SIDE_LIMIT} más, en la lista de abajo`}
        </p>
      ) : null}
    </div>
  );
  const links = (items: Neighbour[], inward: boolean) => {
    const shown = items.slice(0, SIDE_LIMIT);
    const top =
      (height - (shown.length * (CARD + CARD_GAP) - CARD_GAP)) / 2 + CARD / 2;
    const middle = height / 2;
    const bend = LINK_WIDTH / 2;
    return (
      <svg
        className="around-links"
        width={LINK_WIDTH}
        height={height}
        viewBox={`0 0 ${LINK_WIDTH} ${height}`}
        aria-hidden="true"
      >
        {shown.map((item, index) => {
          const y = top + index * (CARD + CARD_GAP);
          const [from, to] = inward ? [y, middle] : [middle, y];
          return (
            <path
              key={item.node.id}
              className={item.onPath ? "is-path" : undefined}
              d={`M0 ${from}C${bend} ${from} ${bend} ${to} ${LINK_WIDTH - 1} ${to}`}
            />
          );
        })}
        {(inward
          ? shown.length
            ? [middle]
            : []
          : shown.map((_, index) => top + index * (CARD + CARD_GAP))
        ).map((y) => (
          <path
            key={y}
            d={`M${LINK_WIDTH - 7} ${y - 4}L${LINK_WIDTH - 1} ${y}L${LINK_WIDTH - 7} ${y + 4}`}
          />
        ))}
      </svg>
    );
  };
  return (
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
  );
}

const kindOf = (node: GraphNode) =>
  node.nodeSource === "KNOWLEDGE"
    ? documentTypeLabel(node.type)
    : `${elementKindLabel(node.type)} (${domainLabel(node.graph_domain).toLowerCase()})`;

const textOf = (value: unknown) =>
  typeof value === "string" || typeof value === "number" ? String(value) : null;

function SelectedElement({ node }: { node: GraphNode }) {
  const validity = validityState(node.lifecycle, node.refresh_status);
  const payload = node.payload ?? {};
  const lines = [textOf(payload.lineStart), textOf(payload.lineEnd)].filter(
    Boolean,
  );
  const file = textOf(payload.path) ?? node.path ?? null;
  return (
    <div>
      <p className="result-state">
        {node.nodeSource === "KNOWLEDGE" ? (
          <Authority
            kind={isReviewed(node.trust_tier) ? "approved" : "draft"}
            label={
              isReviewed(node.trust_tier)
                ? undefined
                : trustLabel(node.trust_tier)
            }
          />
        ) : null}
        <Status tone={validity.tone}>{validity.label}</Status>
        <span>{kindOf(node)}</span>
      </p>
      <TechDetails
        items={[
          [t("Identificador"), node.id],
          [t("Código"), node.canonical_key],
          [
            t("Archivo"),
            file && lines.length
              ? t`${file}, líneas ${lines.join(" a ")}`
              : file,
          ],
          [t("Dominio"), node.graph_domain],
          [t("Grupo"), node.layer],
          [t("Origen y clase"), `${node.nodeSource}, ${node.kind}`],
          [t("Alcance"), node.scope_id],
          [t("Versión"), node.current_revision],
          [t("Confianza"), node.trust_tier],
          [t("Estado"), `${node.lifecycle}, ${node.refresh_status}`],
          [
            t("Actualizado"),
            node.updated_at ? dateTimeLabel(node.updated_at) : null,
          ],
        ]}
      />
    </div>
  );
}

/** Relations as sentences, each with where it comes from. */
function EdgeList({
  edges,
  names,
  onChoose,
}: {
  edges: GraphEdge[];
  names: ReadonlyMap<string, string>;
  /** Lets a person continue from the element at either end. */
  onChoose?: (id: string) => void;
}) {
  const end = (id: string) => {
    const name = names.get(id) ?? id;
    return onChoose ? (
      <button type="button" className="graph-end" onClick={() => onChoose(id)}>
        {name}
      </button>
    ) : (
      <strong>{name}</strong>
    );
  };
  return (
    <ul className="rows">
      {edges.map((edge) => (
        <li key={edge.id} className="row">
          <div className="row-main">
            <p className="graph-sentence">
              {end(edge.from)} {relationLabel(edge.type)} {end(edge.to)}
            </p>
            <p className="row-meta">
              <span>{derivationLabel(edge.derivation)}</span>
              {edge.confidence !== null && edge.confidence !== undefined ? (
                <span>
                  {t("Confianza ")}
                  {Math.round(edge.confidence * 100)} %
                </span>
              ) : null}
              {edge.valid_from ? (
                <span>
                  {t("Válida desde el ")}
                  {dateTimeLabel(edge.valid_from)}
                  {edge.valid_to
                    ? t` hasta el ${dateTimeLabel(edge.valid_to)}`
                    : ""}
                </span>
              ) : null}
              {edge.assertion_lifecycle === "SUPERSEDED" ? (
                <span>{t("Sustituida después por otra")}</span>
              ) : edge.assertion_lifecycle === "RETIRED" ? (
                <span>{t("Retirada después")}</span>
              ) : edge.assertion_lifecycle === "DISPUTED" ? (
                <span>{t("En disputa")}</span>
              ) : null}
            </p>
            <TechDetails
              summary={t("Procedencia")}
              items={[
                [t("Relación"), edge.entityId],
                [t("Tipo"), edge.type],
                [t("Origen"), edge.derivation],
                [t("Versión de origen"), edge.provenance_revision],
                [t("Conjunto de respaldo"), edge.support_set_id],
                [t("Válida desde"), edge.valid_from],
                [t("Válida hasta"), edge.valid_to],
                [t("Registrada"), edge.recorded_at],
                [t("Estado de la afirmación"), edge.assertion_lifecycle],
                [t("Estado en el tiempo"), edge.temporal_state],
              ]}
            >
              <RawData
                name={t("Procedencia completa")}
                file="procedencia.json"
                value={JSON.stringify(
                  {
                    provenance: edge.provenance,
                    sourceIds: edge.source_ids ?? [],
                    evidenceIds: edge.evidence_ids ?? [],
                    locatorRefs: edge.locator_refs ?? [],
                  },
                  null,
                  2,
                )}
              />
            </TechDetails>
          </div>
        </li>
      ))}
    </ul>
  );
}
