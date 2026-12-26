"use client";
import { t } from "../../lib/i18n";

import Link from "next/link";
import { useEffect, useState } from "react";
import { isReviewed, trustLabel } from "../../lib/answer";
import {
  derivationLabel,
  relationLabel,
  validityState,
} from "../../lib/knowledge-words";
import { dateTimeLabel } from "../../lib/labels";
import type { GraphNode } from "../../lib/whole-graph";
import { RawData } from "../components/raw-data";
import { Authority, Section, Status, TechDetails } from "../components/ui";
import { kindOf } from "./kind";

const PAGE = 30;

interface Detail {
  element: {
    key: string;
    revision: string | null;
    updatedAt: string | null;
    payload: Record<string, unknown>;
  };
  relations: Array<{
    id: string;
    from: string;
    to: string;
    type: string;
    derivation: string | null;
    confidence?: number | null;
    validFrom?: string | null;
    validTo?: string | null;
    recordedAt?: string | null;
    provenanceRevision?: string | null;
    supportSetId?: string | null;
    lifecycle?: string | null;
    provenance?: { statement?: string };
  }>;
}

const textOf = (value: unknown) =>
  typeof value === "string" || typeof value === "number" ? String(value) : null;

/** All that is known of an element and of each of its relations. */
export function ElementDetail({
  node,
  vaultId,
  asOf,
  named,
  types,
  onChoose,
}: {
  node: GraphNode;
  vaultId: string;
  asOf: string | null;
  named: (id: string) => GraphNode | undefined;
  /** Relation types the filters leave. */
  types: ReadonlySet<string>;
  onChoose: (at: number) => void;
}) {
  const [found, setFound] = useState<{ id: string; detail: Detail | null }>();
  const [pages, setPages] = useState(1);
  const [words, setWords] = useState("");

  useEffect(() => {
    const stop = new AbortController();
    const query = new URLSearchParams({
      vaultId,
      element: node.id,
      ...(asOf ? { asOf } : {}),
    });
    setPages(1);
    setWords("");
    fetch(`/api/graph?${query}`, { signal: stop.signal })
      .then(async (answer) =>
        setFound({
          id: node.id,
          detail: answer.ok ? ((await answer.json()) as Detail) : null,
        }),
      )
      .catch(() => {
        if (!stop.signal.aborted) setFound({ id: node.id, detail: null });
      });
    return () => stop.abort();
  }, [node.id, vaultId, asOf]);

  const ready = found?.id === node.id ? found : null;
  const detail = ready?.detail ?? null;
  const validity = validityState(node.lifecycle, node.freshness);
  const payload = detail?.element.payload ?? {};
  const lines = [textOf(payload.lineStart), textOf(payload.lineEnd)].filter(
    Boolean,
  );
  const wanted = words.trim().toLocaleLowerCase();
  const relations = (detail?.relations ?? []).filter(
    ({ type, from, to }) =>
      types.has(type) &&
      (!wanted ||
        [from, to].some((id) =>
          named(id)?.title.toLocaleLowerCase().includes(wanted),
        )),
  );
  const end = (id: string) => {
    const other = named(id);
    return !other || other.id === node.id ? (
      <strong>{other?.title ?? id}</strong>
    ) : (
      <button
        type="button"
        className="graph-end"
        title={other.path ?? undefined}
        onClick={() => onChoose(other.at)}
      >
        {other.title}
      </button>
    );
  };

  return (
    <Section
      id="graph-relations"
      title={t`Relaciones de «${node.title}»`}
      action={
        node.source === "KNOWLEDGE" ? (
          <Link href={`/documents/${node.id.slice("knowledge:".length)}`}>
            {t("Abrir documento")}
          </Link>
        ) : null
      }
    >
      <p className="result-state">
        {node.source === "KNOWLEDGE" ? (
          <Authority
            kind={isReviewed(node.trust) ? "approved" : "draft"}
            label={isReviewed(node.trust) ? undefined : trustLabel(node.trust)}
          />
        ) : null}
        <Status tone={validity.tone}>{validity.label}</Status>
        <span>{kindOf(node)}</span>
        {node.repository ? <span>{node.repository}</span> : null}
      </p>
      {textOf(payload.definition) ? (
        <blockquote>{textOf(payload.definition)}</blockquote>
      ) : null}
      {!ready ? (
        <p className="muted" role="status">
          {t("Cargando…")}
        </p>
      ) : !detail ? (
        <p role="alert">{t("No se pudo leer. Prueba otra vez.")}</p>
      ) : (
        <>
          <TechDetails
            items={[
              [t("Identificador"), node.id],
              [t("Código"), detail.element.key],
              [
                t("Archivo"),
                node.path && lines.length
                  ? t`${node.path}, líneas ${lines.join(" a ")}`
                  : node.path,
              ],
              [t("Dominio"), node.domain],
              [t("Origen y clase"), `${node.source}, ${node.kind}`],
              [t("Versión"), detail.element.revision],
              [t("Confianza"), node.trust],
              [t("Estado"), `${node.lifecycle}, ${node.freshness}`],
              [
                t("Actualizado"),
                detail.element.updatedAt
                  ? dateTimeLabel(detail.element.updatedAt)
                  : null,
              ],
            ]}
          >
            <RawData
              name={t("Procedencia completa")}
              file="relaciones.json"
              value={JSON.stringify(detail, null, 2)}
            />
          </TechDetails>
          {detail.relations.length > PAGE ? (
            <label className="graph-search">
              {t("Buscar entre sus relaciones")}
              <input
                type="search"
                value={words}
                onChange={(event) => {
                  setWords(event.target.value);
                  setPages(1);
                }}
              />
            </label>
          ) : null}
          {relations.length ? (
            <ul className="rows">
              {relations.slice(0, pages * PAGE).map((one) => (
                <li key={one.id} className="row">
                  <div className="row-main">
                    <p className="graph-sentence">
                      {end(one.from)} {relationLabel(one.type)} {end(one.to)}
                    </p>
                    <p className="row-meta">
                      <span>{derivationLabel(one.derivation)}</span>
                      {one.provenance?.statement ? (
                        <q>{one.provenance.statement}</q>
                      ) : null}
                      {typeof one.confidence === "number" ? (
                        <span>
                          {t("Confianza ")}
                          {Math.round(one.confidence * 100)} %
                        </span>
                      ) : null}
                      {one.validFrom ? (
                        <span>
                          {t("Válida desde el ")}
                          {dateTimeLabel(one.validFrom)}
                          {one.validTo
                            ? t` hasta el ${dateTimeLabel(one.validTo)}`
                            : ""}
                        </span>
                      ) : null}
                      {one.lifecycle === "SUPERSEDED" ? (
                        <span>{t("Sustituida después por otra")}</span>
                      ) : one.lifecycle === "RETIRED" ? (
                        <span>{t("Retirada después")}</span>
                      ) : one.lifecycle === "DISPUTED" ? (
                        <span>{t("En disputa")}</span>
                      ) : null}
                    </p>
                    <TechDetails
                      summary={t("Procedencia")}
                      items={[
                        [t("Relación"), one.id],
                        [t("Tipo"), one.type],
                        [t("Origen"), one.derivation],
                        [t("Versión de origen"), one.provenanceRevision],
                        [t("Conjunto de respaldo"), one.supportSetId],
                        [t("Válida desde"), one.validFrom],
                        [t("Válida hasta"), one.validTo],
                        [t("Registrada"), one.recordedAt],
                        [t("Estado de la afirmación"), one.lifecycle],
                      ]}
                    />
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p>
              {detail.relations.length
                ? t("No tiene relaciones con los filtros actuales.")
                : asOf
                  ? t("En esa fecha no tenía relaciones registradas.")
                  : t(
                      "No tiene relaciones registradas. Aparecerán cuando un documento lo enlace o declare una relación con él.",
                    )}
            </p>
          )}
          {relations.length > pages * PAGE ? (
            <button type="button" onClick={() => setPages(pages + 1)}>
              {t`Ver más (quedan ${relations.length - pages * PAGE})`}
            </button>
          ) : null}
        </>
      )}
    </Section>
  );
}
