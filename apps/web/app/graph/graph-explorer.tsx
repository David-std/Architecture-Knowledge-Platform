"use client";
import { t } from "../../lib/i18n";

import Link from "next/link";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { trustLabel } from "../../lib/answer";
import {
  derivationLabel,
  domainLabel,
  relationLabel,
  validityState,
} from "../../lib/knowledge-words";
import { dateTimeLabel } from "../../lib/labels";
import {
  degreeOf,
  reachedFrom,
  readWholeGraph,
  shortestPath,
  type WholeGraph,
  type WholeGraphAnswer,
} from "../../lib/whole-graph";
import { Empty, Notice, Section, Status } from "../components/ui";
import { Around } from "./around";
import { ElementDetail } from "./element-detail";
import { ElementSearch, searchElements } from "./element-search";
import { kindOf } from "./kind";
import { Sky, short } from "./sky";

/** What someone came to look at. */
type About = "todo" | "documentos" | "codigo";
const PAGE = 10;
const REACHED = 8;
const PHONE = "(max-width: 760px)";
const onPhone = (changed: () => void) => {
  const query = window.matchMedia(PHONE);
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
};
const number = (value: number) => value.toLocaleString("es-ES");
const CURRENT = new Set(["CURRENT", "FRESH", "READY"]);

/** Brings all the relations of a base and shows them. */
export function GraphExplorer({
  vaultId,
  asOf,
}: {
  vaultId: string;
  asOf: string | null;
}) {
  const [graph, setGraph] = useState<WholeGraph>();
  const [problem, setProblem] = useState(false);
  useEffect(() => {
    const stop = new AbortController();
    const query = new URLSearchParams({ vaultId, ...(asOf ? { asOf } : {}) });
    fetch(`/api/graph?${query}`, { signal: stop.signal })
      .then(async (answer) => {
        if (!answer.ok) throw new Error(String(answer.status));
        setGraph(readWholeGraph((await answer.json()) as WholeGraphAnswer));
      })
      .catch(() => {
        if (!stop.signal.aborted) setProblem(true);
      });
    return () => stop.abort();
  }, [vaultId, asOf]);

  if (problem)
    return (
      <Notice tone="critical" role="alert">
        <p>{t("No se pudo leer. Prueba otra vez.")}</p>
      </Notice>
    );
  return graph ? (
    <Explorer graph={graph} vaultId={vaultId} />
  ) : (
    <div className="graph columns">
      <div className="stars">
        <div className="sky" />
        <p className="stars-placing is-alone" role="status">
          {t("Cargando…")}
        </p>
      </div>
    </div>
  );
}

function Explorer({ graph, vaultId }: { graph: WholeGraph; vaultId: string }) {
  const { nodes } = graph;
  const phone = useSyncExternalStore(
    onPhone,
    () => window.matchMedia(PHONE).matches,
    () => false,
  );
  const listed = useMemo(() => {
    const all = (pick: (node: (typeof nodes)[number]) => string) =>
      [...new Set(nodes.map(pick))].sort();
    return {
      domains: all(({ domain }) => domain),
      trust: all(({ trust }) => trust),
      freshness: all(({ freshness }) => freshness),
      repositories: all(({ repository }) => repository ?? "").filter(Boolean),
    };
  }, [nodes]);
  const [domains, setDomains] = useState(() => new Set(listed.domains));
  const [types, setTypes] = useState(() => new Set(graph.relations));
  const [trust, setTrust] = useState("ALL");
  const [freshness, setFreshness] = useState("ALL");
  const [selected, setSelected] = useState<number | null>(null);
  const [target, setTarget] = useState<number | null>(null);
  const [steps, setSteps] = useState(1);
  const [close, setClose] = useState(false);
  const [about, setAbout] = useState<About>("todo");
  const [repository, setRepository] = useState("");
  const [words, setWords] = useState("");
  const [page, setPage] = useState(1);

  const { shown, seen, visible } = useMemo(() => {
    const shown = Uint8Array.from(nodes, (node) =>
      Number(
        domains.has(node.domain) &&
          (about === "todo" ||
            (about === "codigo") === (node.source === "FEDERATED")) &&
          (!repository || !node.repository || node.repository === repository) &&
          (trust === "ALL" || node.trust === trust) &&
          (freshness === "ALL" || node.freshness === freshness),
      ),
    );
    let visible = 0;
    const seen = Uint8Array.from(graph.from, (from, at) => {
      const yes =
        shown[from]! &
        shown[graph.to[at]!]! &
        Number(types.has(graph.relations[graph.relation[at]!]!));
      visible += yes;
      return yes;
    });
    return { shown, seen, visible };
  }, [graph, nodes, about, repository, domains, types, trust, freshness]);
  const byId = useMemo(
    () => new Map(nodes.map((node) => [node.id, node])),
    [nodes],
  );
  const way = useMemo(
    () =>
      selected === null || target === null
        ? null
        : shortestPath(graph, selected, target, (at) => Boolean(seen[at])),
    [graph, seen, selected, target],
  );
  const path = useMemo(() => new Set(way), [way]);
  const reached = useMemo(
    () =>
      selected === null
        ? []
        : reachedFrom(graph, selected, steps, (at) => Boolean(seen[at])),
    [graph, seen, selected, steps],
  );
  const derivations = useMemo(() => {
    const counts = new Map<string, number>();
    graph.derivation.forEach((one, at) => {
      if (!seen[at]) return;
      const key = derivationLabel(graph.derivations[one] || null);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    });
    return [...counts].sort((left, right) => right[1] - left[1]);
  }, [graph, seen]);

  const node = selected === null ? null : nodes[selected]!;
  const near = close || phone;
  const filtered =
    domains.size < listed.domains.length ||
    types.size < graph.relations.length ||
    trust !== "ALL" ||
    freshness !== "ALL";
  const choose = (at: number | null) => {
    setSelected(at);
    if (at === target) setTarget(null);
  };
  const matching = useMemo(
    () => (node ? [] : searchElements(graph, words, shown)),
    [graph, node, words, shown],
  );
  const pages = Math.max(1, Math.ceil(matching.length / PAGE));
  const current = Math.min(page, pages);
  const toggled = <T,>(set: ReadonlySet<T>, one: T) => {
    const next = new Set(set);
    if (!next.delete(one)) next.add(one);
    return next;
  };
  const documents = nodes.filter(({ source }) => source === "KNOWLEDGE").length;
  const concepts = nodes.filter(({ source }) => source === "ENTITY").length;
  const others = nodes.length - documents - concepts;
  const told = graph.from.some((from) => nodes[from]!.source !== "FEDERATED");
  const abouts =
    others && documents + concepts ? (
      <div
        className="view-switch"
        role="group"
        aria-label={t("Qué relaciones se ven")}
      >
        {(
          [
            ["todo", t("Todo")],
            ["documentos", t("Documentos")],
            ["codigo", t("Código")],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={about === id}
            onClick={() => {
              setAbout(id);
              setSelected(null);
              setTarget(null);
              setClose(false);
              setPage(1);
            }}
          >
            {label}
          </button>
        ))}
      </div>
    ) : null;
  const repositories =
    listed.repositories.length > 1 && about !== "documentos" ? (
      <select
        className="graph-repository"
        aria-label={t("Repositorio")}
        title={repository || undefined}
        value={repository}
        onChange={(event) => {
          setRepository(event.target.value);
          setSelected(null);
          setTarget(null);
          setPage(1);
        }}
      >
        <option value="">
          {t`Los ${listed.repositories.length} repositorios`}
        </option>
        {listed.repositories.map((one) => (
          <option key={one} value={one}>
            {one === repository ? short(one, 24) : one}
          </option>
        ))}
      </select>
    ) : null;
  const stale = nodes.filter(
    (one) => !CURRENT.has(one.freshness.toUpperCase()),
  ).length;

  return (
    <div className="columns graph">
      <div className="graph-main">
        <dl className="graph-figures">
          {(
            [
              [t("Documentos"), documents],
              [t("Conceptos"), concepts],
              [
                t("Partes del código"),
                repository
                  ? nodes.filter((one) => one.repository === repository).length
                  : others,
              ],
              [t("Relaciones"), repository ? visible : graph.from.length],
              [t("Por actualizar"), stale],
            ] as const
          )
            .filter(([, count]) => count)
            .map(([label, count]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{number(count)}</dd>
              </div>
            ))}
        </dl>
        {(about === "documentos" || !others) && documents && !told ? (
          <Notice role="status" title={t("Nada une todavía estos documentos")}>
            <p>
              {t(
                "Es opcional. Si eliges quién lee las relaciones, cada documento que añadas llegará a revisión con las que un modelo encuentre escritas en él, y se unirán los que nombran lo mismo.",
              )}
            </p>
            <p>
              {t(
                "Los que ya están no se leen solos: pulsa «Volver a leer» en su fuente.",
              )}
            </p>
            <p className="actions">
              <Link className="button" href="/admin/models">
                {t("Elegir quién las lee")}
              </Link>
              <Link
                className="button"
                href={`/sources?vaultId=${encodeURIComponent(vaultId)}`}
              >
                {t("Ir a las fuentes")}
              </Link>
            </p>
          </Notice>
        ) : null}
        <div className="graph-controls">
          {visible && !phone ? (
            <div
              className="view-switch"
              role="group"
              aria-label={t("Cómo verlo")}
            >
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
                onClick={() => setClose(true)}
              >
                {t("De cerca")}
              </button>
            </div>
          ) : null}
          {near ? abouts : null}
          {near ? repositories : null}
        </div>
        {graph.asOf ? (
          <p className="muted">
            {t`Las relaciones entre código y sistemas son las que valían el ${dateTimeLabel(graph.asOf)}. Las relaciones entre documentos y los datos de cada elemento son los de ahora.`}
          </p>
        ) : null}
        {node && near ? (
          <p className="graph-from">
            <span>
              {t("Punto de partida: ")}
              <strong>{node.title}</strong>
            </span>
            <button
              type="button"
              onClick={() => {
                choose(null);
                setTarget(null);
                setClose(false);
              }}
            >
              {t("Elegir otro")}
            </button>
          </p>
        ) : null}
        {near || (!visible && about !== "documentos") ? null : (
          <Sky
            key={`${about} ${repository}`}
            choice={abouts}
            corner={repositories}
            graph={graph}
            shown={shown}
            seen={seen}
            selected={selected}
            onSelect={choose}
            onEnter={(at) => {
              choose(at);
              setClose(true);
            }}
          />
        )}
        {near && node ? (
          <Around
            graph={graph}
            at={node.at}
            seen={seen}
            path={path}
            onChoose={choose}
          />
        ) : null}
        {near && !node ? (
          <Empty
            action={
              phone ? null : (
                <button type="button" onClick={() => setClose(false)}>
                  {t("Volver al dibujo")}
                </button>
              )
            }
          >
            {t(
              "Elige antes un elemento: pulsa un punto del dibujo o búscalo aquí abajo.",
            )}
          </Empty>
        ) : null}
        {node && target !== null ? (
          <Section id="graph-path" title={t("Por qué están conectados")}>
            {way ? (
              <ol className="graph-way">
                {way.map((at) => (
                  <li key={at}>
                    <button
                      type="button"
                      className="graph-end"
                      onClick={() => choose(graph.from[at]!)}
                    >
                      {nodes[graph.from[at]!]!.title}
                    </button>{" "}
                    {relationLabel(graph.relations[graph.relation[at]!]!)}{" "}
                    <button
                      type="button"
                      className="graph-end"
                      onClick={() => choose(graph.to[at]!)}
                    >
                      {nodes[graph.to[at]!]!.title}
                    </button>
                  </li>
                ))}
              </ol>
            ) : (
              <p>
                {t(
                  "No hay un camino en ese sentido con los filtros actuales. Prueba a partir del otro elemento.",
                )}
              </p>
            )}
          </Section>
        ) : null}
        {node ? (
          <ElementDetail
            node={node}
            vaultId={vaultId}
            asOf={graph.asOf}
            named={(id) => byId.get(id)}
            types={types}
            onChoose={choose}
          />
        ) : (
          <Section
            id="graph-start"
            title={t("Elige por dónde empezar")}
            help={t(
              "Busca un documento o un elemento de código y verás con qué está relacionado.",
            )}
          >
            <label className="graph-search">
              {t("Buscar por título, código o ruta")}
              <input
                type="search"
                value={words}
                onChange={(event) => {
                  setWords(event.target.value);
                  setPage(1);
                }}
              />
            </label>
            {matching.length ? (
              <>
                <table className="stack-table graph-list">
                  <thead>
                    <tr>
                      <th>{t("Elemento")}</th>
                      <th>{t("Qué es")}</th>
                      <th className="is-number">{t("Relaciones")}</th>
                      <th>{t("Vigencia")}</th>
                      <th>
                        <span className="visually-hidden">{t("Elegir")}</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {matching
                      .slice((current - 1) * PAGE, current * PAGE)
                      .map((one) => {
                        const validity = validityState(
                          one.lifecycle,
                          one.freshness,
                        );
                        return (
                          <tr key={one.id}>
                            <td data-label={t("Elemento")}>
                              <strong>{one.title}</strong>
                              {one.path && one.path !== one.title ? (
                                <code className="cell-support">
                                  {one.path.replace(/^projects\//u, "")}
                                </code>
                              ) : null}
                            </td>
                            <td data-label={t("Qué es")}>{kindOf(one)}</td>
                            <td
                              className="is-number"
                              data-label={t("Relaciones")}
                            >
                              {number(degreeOf(graph, one.at))}
                            </td>
                            <td data-label={t("Vigencia")}>
                              <Status tone={validity.tone}>
                                {validity.label}
                              </Status>
                            </td>
                            <td className="is-action">
                              <button
                                type="button"
                                aria-label={t`Seleccionar: ${one.title}`}
                                onClick={() => {
                                  choose(one.at);
                                  setClose(true);
                                }}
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
                    disabled={current <= 1}
                    onClick={() => setPage(current - 1)}
                  >
                    {t("Anterior")}
                  </button>
                  <span>
                    {t`${number(matching.length)} elementos, página ${number(current)} de ${number(pages)}`}
                  </span>
                  <button
                    type="button"
                    disabled={current >= pages}
                    onClick={() => setPage(current + 1)}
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
          </Section>
        )}
      </div>
      <aside className="graph-side aside" aria-label={t("Controles")}>
        <fieldset>
          <legend>{t("Camino hasta otro elemento")}</legend>
          <ElementSearch
            graph={graph}
            shown={shown}
            label={t("Desde el elemento")}
            chosen={node}
            onChoose={choose}
          />
          <ElementSearch
            graph={graph}
            shown={shown}
            label={t("Hasta dónde")}
            chosen={target === null ? null : nodes[target]!}
            disabled={!node}
            onChoose={setTarget}
          />
          {node && target !== null ? (
            <p role="status">
              {way
                ? t`Hay un camino que pasa por ${way.length + 1} elementos.`
                : t(
                    "No hay un camino desde el elemento de partida hasta el destino con lo que se ve.",
                  )}
            </p>
          ) : null}
        </fieldset>
        {node && target === null ? (
          <fieldset>
            <legend>{t("A qué llega")}</legend>
            <label>
              {t("Hasta cuántos pasos se sigue el efecto")}
              <select
                value={steps}
                onChange={(event) => setSteps(Number(event.target.value))}
              >
                {[1, 2, 3, 4, 5].map((one) => (
                  <option key={one} value={one}>
                    {one}
                  </option>
                ))}
              </select>
            </label>
            <p role="status">
              {t`Desde el elemento de partida se llega a ${number(reached.length)} ${reached.length === 1 ? t("elemento") : t("elementos")}.`}
            </p>
            <Reached
              key={`${node.id} ${steps}`}
              titles={reached.map((at) => nodes[at]!)}
              onChoose={choose}
            />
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
                  {listed.trust.map((tier) => (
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
                  {listed.freshness.map((state) => (
                    <option key={state} value={state}>
                      {validityState("ACTIVE", state).label} ({state})
                    </option>
                  ))}
                </select>
              </label>
              {listed.domains.map((domain) => (
                <label key={domain}>
                  <input
                    type="checkbox"
                    checked={domains.has(domain)}
                    onChange={() => setDomains(toggled(domains, domain))}
                  />
                  {domainLabel(domain)}
                </label>
              ))}
            </fieldset>
            <fieldset>
              <legend>{t("Qué relaciones se ven")}</legend>
              {graph.relations.map((type) => (
                <label key={type}>
                  <input
                    type="checkbox"
                    checked={types.has(type)}
                    onChange={() => setTypes(toggled(types, type))}
                  />
                  {relationLabel(type)}
                </label>
              ))}
              {derivations.length ? (
                <>
                  <p className="muted">{t("De dónde salen las que se ven:")}</p>
                  <ul className="muted">
                    {derivations.map(([derivation, count]) => (
                      <li key={derivation}>
                        {derivation}: {number(count)}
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

function Reached({
  titles,
  onChoose,
}: {
  titles: ReadonlyArray<{ id: string; at: number; title: string }>;
  onChoose: (at: number) => void;
}) {
  const [most, setMost] = useState(REACHED);
  return (
    <ul className="graph-reached">
      {titles.slice(0, most).map(({ id, at, title }) => (
        <li key={id}>
          <button type="button" onClick={() => onChoose(at)}>
            {title}
          </button>
        </li>
      ))}
      {titles.length > most ? (
        <li>
          <button type="button" onClick={() => setMost(most + 40)}>
            {t`Ver más (quedan ${titles.length - most})`}
          </button>
        </li>
      ) : null}
    </ul>
  );
}
