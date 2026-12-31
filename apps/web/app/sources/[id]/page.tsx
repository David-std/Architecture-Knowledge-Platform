import { can } from "../../../lib/can";
import { localized, t } from "../../../lib/i18n";
import { InBase } from "../../components/base-menu";
import { readAgain } from "./actions";
import { may, type SignedIn } from "../../../lib/permissions";
import { RawData } from "../../components/raw-data";
import { readingParts, type ReadBlock } from "../../../lib/reading";
import Link from "next/link";
import { akp, akpPage, akpOptional } from "../../../lib/api";
import {
  ClassificationPanel,
  type ClassificationView,
} from "./classification-panel";
import {
  Authority,
  Notice,
  PageHeader,
  Row,
  Rows,
  Section,
  Status,
  TechDetails,
} from "../../components/ui";
import { isReviewed, trustLabel } from "../../../lib/answer";
import { artifactFragments, formatBytes } from "../../../lib/ingest";
import {
  dateText,
  documentTypeLabel,
  mediaLabel,
  sourceState,
  validityState,
} from "../../../lib/knowledge-words";
import { codeLabel, dateTimeLabel } from "../../../lib/labels";
import { SourceViewer } from "./source-viewer";
import {
  locatorHighlight,
  pageBoxes,
  type HighlightPassage,
} from "../../../lib/source-geometry";

interface ArtifactItem {
  id?: string;
  kind?: string;
  text?: string;
  locator?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  headers?: string[];
  rows?: string[][];
}

interface DocumentArtifact {
  blocks?: ReadBlock[];
  warnings?: string[];
  quality_metrics?: Record<string, string | number | boolean>;
  headings?: ArtifactItem[];
  paragraphs?: ArtifactItem[];
  tables?: ArtifactItem[];
  figures?: ArtifactItem[];
  equations?: ArtifactItem[];
  locators?: Array<Record<string, unknown>>;
}

interface SourceArtifact {
  id: string;
  kind: string;
  source_hash: string;
  extractor: string;
  extractor_version: string;
  quality: string;
  metadata?: Record<string, unknown>;
  document_artifact?: DocumentArtifact;
  structured_content_hash?: string;
  created_at?: string;
}

interface EvidenceRow {
  id: string;
  locator: Record<string, unknown>;
  content_hash: string;
  excerpt: string;
  review_status: string;
  created_at?: string;
}

interface SourceResponse {
  source: {
    id: string;
    title: string;
    media_type: string;
    sha256: string;
    byte_size: number;
    vault_id?: string | null;
    status: string;
    metadata?: Record<string, unknown>;
    created_at?: string;
  };
  artifacts: SourceArtifact[];
  evidence: EvidenceRow[];
  descendants: Array<{
    id: string;
    title: string;
    type: string;
    lifecycle: string;
    trust_tier: string;
    current_revision?: string;
    refresh_status?: string;
  }>;
  reviews: Array<{
    id: string;
    status: string;
    base_commit?: string;
    head_commit?: string;
    merged_commit?: string;
    created_at?: string;
  }>;
}

/** Where a unit sits in the original, in words. */
function locatorLabel(locator: Record<string, unknown> | undefined): string {
  const parts = [
    locator?.page ? t`página ${String(locator.page)}` : null,
    locator?.sheet ? t`hoja ${String(locator.sheet)}` : null,
    locator?.timestamp_start !== undefined
      ? t`del segundo ${String(locator.timestamp_start)} al ${String(locator.timestamp_end ?? "?")}`
      : null,
  ].filter(Boolean);
  return parts.join(", ") || t("sin posición registrada");
}

function scalarMetadata(
  metadata: Record<string, unknown> | undefined,
): Array<[string, string]> {
  if (!metadata) return [];
  return Object.entries(metadata)
    .filter(([, value]) =>
      ["string", "number", "boolean"].includes(typeof value),
    )
    .slice(0, 8)
    .map(([key, value]) => [key, String(value)]);
}

/** Why an original was not read again. */
const READING: Readonly<Record<string, string>> = localized(() => ({
  SOURCE_BEING_READ: t("Este original ya se está leyendo."),
  SOURCE_PROPOSAL_WAITING: t(
    "Su última lectura espera una decisión en Revisiones.",
  ),
}));

export default async function SourcePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    result?: string;
    /** A passage or fragment key to highlight on arrival. */
    resaltar?: string;
    /** An evidence id, as linked from a search result's citation. */
    evidencia?: string;
    /** The page to open the original at. */
    pagina?: string;
  }>;
}) {
  const { id } = await params;
  const {
    result: actionResult,
    resaltar,
    evidencia,
    pagina,
  } = await searchParams;
  const result = await akpPage<SourceResponse>(`/v1/operator/sources/${id}`);
  const classification = await akpOptional<ClassificationView>(
    `/v1/sources/${encodeURIComponent(id)}/classification`,
  );
  const canCurate = may(
    await akp<SignedIn>("/v1/operator/me"),
    "knowledge:curate",
  );
  const { source } = result;
  // Label evidence and cited evidence the extractor located on a page.
  const passages: HighlightPassage[] = [
    ...(classification?.proposal?.labels ?? []).flatMap((label) => {
      const evidence = label.evidence;
      const boxes = pageBoxes(evidence?.boxes);
      return evidence?.page && boxes.length
        ? [
            {
              key: `clasificacion-${label.kind}`,
              label: t`Por qué parece «${documentTypeLabel(label.kind)}»`,
              text: evidence.quote,
              page: evidence.page,
              boxes,
            },
          ]
        : [];
    }),
    ...result.evidence.flatMap((row) => {
      const passage = locatorHighlight(
        `evidencia-${row.id}`,
        t("Evidencia citada"),
        row.excerpt,
        row.locator,
      );
      return passage ? [passage] : [];
    }),
  ];
  const initialHighlight =
    resaltar ?? (evidencia ? `evidencia-${evidencia}` : undefined);
  const state = sourceState(source.status);
  const added = dateText(source.created_at);
  const pending = result.reviews.find((review) => review.status === "PENDING");

  return (
    <main>
      <InBase id={source.vault_id} />
      <PageHeader
        title={source.title || t("Documento sin título")}
        help={t(
          "El original y lo que se leyó de él. No es conocimiento aprobado.",
        )}
        state={
          <>
            <Authority kind="source" />
            <Status tone={state.tone}>{state.label}</Status>
            <span>{mediaLabel(source.media_type)}</span>
            {added ? (
              <span>
                {t("Añadida el ")}
                {dateTimeLabel(added)}
              </span>
            ) : null}
          </>
        }
        actions={
          pending ? (
            <Link
              className="button-primary"
              href={`/reviews/${encodeURIComponent(pending.id)}`}
            >
              {(await can("knowledge:review"))
                ? t("Revisar la propuesta")
                : t("Leer la propuesta")}
            </Link>
          ) : source.status === "ACTIVE" ? (
            <form action={readAgain}>
              <input type="hidden" name="sourceId" value={source.id} />
              <button type="submit">{t("Volver a leer")}</button>
            </form>
          ) : null
        }
      />

      {actionResult && Object.hasOwn(READING, actionResult) ? (
        <Notice tone="attention" role="status">
          <p>{READING[actionResult]}</p>
        </Notice>
      ) : null}
      <SourceViewer
        sourceId={source.id}
        mediaType={source.media_type}
        title={source.title || id}
        fragments={artifactFragments(
          result.artifacts[0]?.document_artifact ?? {},
        )}
        parts={readingParts(result.artifacts[0]?.document_artifact ?? {})}
        passages={passages}
        initialHighlight={initialHighlight}
        initialPage={Number.parseInt(pagina ?? "", 10) || undefined}
      />

      <div className={classification ? "columns source-below" : undefined}>
        {classification ? (
          <ClassificationPanel
            sourceId={source.id}
            mediaType={source.media_type}
            view={classification}
            canCurate={canCurate}
            result={actionResult}
          />
        ) : null}

        <Section
          id="source-uses"
          title={t("Qué salió de esta fuente")}
          help={t(
            "Las propuestas que se hicieron con ella y los documentos que se apoyan en ella.",
          )}
        >
          {result.reviews.length || result.descendants.length ? (
            <Rows>
              {result.reviews.map((review) => (
                <Row
                  key={review.id}
                  title={
                    <Link href={`/reviews/${encodeURIComponent(review.id)}`}>
                      {t("Propuesta para incorporar esta fuente")}
                    </Link>
                  }
                  status={
                    review.status === "PENDING" ? (
                      <Status tone="attention">{t("Espera revisión")}</Status>
                    ) : (
                      <Status
                        tone={review.status === "APPROVED" ? "ok" : "quiet"}
                      >
                        {codeLabel(review.status)}
                      </Status>
                    )
                  }
                  meta={[
                    dateText(review.created_at)
                      ? t`Creada el ${dateTimeLabel(review.created_at)}`
                      : null,
                  ]}
                  detail={
                    <TechDetails
                      items={[
                        [t("Revisión"), review.id],
                        [t("Versión de partida"), review.base_commit],
                        [t("Versión propuesta"), review.head_commit],
                        [t("Versión publicada"), review.merged_commit],
                      ]}
                    />
                  }
                />
              ))}
              {result.descendants.map((document) => {
                const validity = validityState(
                  document.lifecycle,
                  document.refresh_status,
                );
                return (
                  <Row
                    key={document.id}
                    title={
                      <Link href={`/documents/${document.id}`}>
                        {document.title}
                      </Link>
                    }
                    status={
                      <>
                        <Authority
                          kind={
                            isReviewed(document.trust_tier)
                              ? "approved"
                              : "draft"
                          }
                          label={
                            isReviewed(document.trust_tier)
                              ? undefined
                              : trustLabel(document.trust_tier)
                          }
                        />
                        <Status tone={validity.tone}>{validity.label}</Status>
                      </>
                    }
                    meta={[documentTypeLabel(document.type)]}
                    detail={
                      <TechDetails
                        items={[
                          [t("Documento"), document.id],
                          [t("Versión"), document.current_revision],
                        ]}
                      />
                    }
                  />
                );
              })}
            </Rows>
          ) : (
            <p className="muted">
              {t("Todavía no hay propuestas ni documentos que salgan de ella.")}
            </p>
          )}
        </Section>
      </div>

      <Section
        id="source-reading"
        title={t("Cómo se leyó")}
        help={t(
          "Detalles técnicos de la lectura automática y de los pasajes guardados para poder citarlos.",
        )}
      >
        {result.artifacts.length ? (
          result.artifacts.map((artifact) => (
            <Artifact key={artifact.id} artifact={artifact} />
          ))
        ) : (
          <Notice role="status">
            <p>
              {t(
                "Todavía no hay una lectura guardada de este documento. Su estado está en ",
              )}
              <Link href="/jobs">{t("Procesamiento")}</Link>.
            </p>
          </Notice>
        )}
        <div className="row-detail">
          <EvidenceDetails evidence={result.evidence} />
          <TechDetails
            summary={t("Datos del archivo")}
            items={[
              [t("Identificador"), source.id],
              [t("Tipo de archivo"), source.media_type],
              [
                t("Tamaño"),
                `${formatBytes(source.byte_size)} (${source.byte_size} bytes)`,
              ],
              [t("Huella SHA-256"), source.sha256],
              [t("Estado"), source.status],
            ]}
          >
            <RawData
              name={t("Datos añadidos al subirla")}
              file="fuente.json"
              value={JSON.stringify(source.metadata ?? {}, null, 2)}
            />
          </TechDetails>
        </div>
      </Section>
    </main>
  );
}

function Artifact({ artifact }: { artifact: SourceArtifact }) {
  const document = artifact.document_artifact ?? {};
  const tables = document.tables ?? [];
  const figures = document.figures ?? [];
  const found = (
    [
      [document.headings, t("título"), t("títulos")],
      [document.paragraphs, t("párrafo"), t("párrafos")],
      [tables, t("tabla"), t("tablas")],
      [figures, t("figura"), t("figuras")],
      [document.equations, t("ecuación"), t("ecuaciones")],
    ] as const
  ).flatMap(([items, one, many]) =>
    items?.length ? [`${items.length} ${items.length === 1 ? one : many}`] : [],
  );
  return (
    <article>
      <h3>
        {t("Leído con ")}
        {artifact.extractor} {artifact.extractor_version}
      </h3>
      <p className="muted">
        {found.length
          ? t`Se encontraron ${found.join(", ")}.`
          : t("No se encontró contenido legible.")}
      </p>
      {tables.length ? (
        <details>
          <summary>
            {t("Tablas leídas (")}
            {tables.length})
          </summary>
          {tables.slice(0, 4).map((table, tableIndex) => (
            <div key={table.id ?? tableIndex}>
              <p className="muted">
                {t("Tabla ")}
                {tableIndex + 1}, {locatorLabel(table.locator)}
              </p>
              <table>
                {table.headers?.length ? (
                  <thead>
                    <tr>
                      {table.headers.map((header, index) => (
                        <th key={`${header}-${index}`}>{header}</th>
                      ))}
                    </tr>
                  </thead>
                ) : null}
                <tbody>
                  {(table.rows ?? []).slice(0, 10).map((row, rowIndex) => (
                    <tr key={rowIndex}>
                      {row.map((cell, cellIndex) => (
                        <td key={cellIndex}>{cell}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
          {tables.length > 4 ||
          tables.some((table) => (table.rows ?? []).length > 10) ? (
            <p className="muted">
              {t(
                "Se muestran las primeras 4 tablas y 10 filas de cada una. El resto está en los datos completos de la lectura.",
              )}
            </p>
          ) : null}
        </details>
      ) : null}
      {figures.length ? (
        <details>
          <summary>
            {t("Figuras encontradas (")}
            {figures.length})
          </summary>
          <Rows>
            {figures.slice(0, 6).map((figure, index) => {
              const metadata = scalarMetadata(figure.metadata);
              return (
                <Row
                  key={figure.id ?? index}
                  title={t`Figura ${index + 1}`}
                  summary={figure.text || t("Sin texto ni pie de figura.")}
                  meta={[locatorLabel(figure.locator)]}
                  detail={<TechDetails items={metadata} />}
                />
              );
            })}
          </Rows>
          {figures.length > 6 ? (
            <p className="muted">
              {t("Se muestran 6 de ")}
              {figures.length}
              {t(
                " figuras. El resto está en los datos completos de la lectura.",
              )}
            </p>
          ) : null}
        </details>
      ) : null}
      <TechDetails
        summary={t("Lectura completa")}
        items={[
          [t("Lectura"), artifact.id],
          [t("Calidad declarada"), artifact.quality],
          [t("Clase"), artifact.kind],
          [t("Avisos"), document.warnings?.join(", ")],
          [t("Huella del original"), artifact.source_hash],
          [t("Huella del contenido"), artifact.structured_content_hash],
        ]}
      >
        <RawData
          name={t("Lectura completa")}
          file="lectura.json"
          value={JSON.stringify(artifact, null, 2)}
        />
      </TechDetails>
    </article>
  );
}

function EvidenceDetails({ evidence }: { evidence: EvidenceRow[] }) {
  if (!evidence.length)
    return (
      <p className="muted">
        {t("Todavía no hay pasajes guardados para citar.")}
      </p>
    );
  return (
    <TechDetails summary={t`Pasajes guardados para citar (${evidence.length})`}>
      <Rows>
        {evidence.map((row) => (
          <Row
            key={row.id}
            title={`Pasaje, ${locatorLabel(row.locator)}`}
            summary={row.excerpt}
            detail={
              <TechDetails
                items={[
                  [t("Evidencia"), row.id],
                  [t("Estado de revisión"), row.review_status],
                  [t("Huella del pasaje"), row.content_hash],
                ]}
              />
            }
          />
        ))}
      </Rows>
    </TechDetails>
  );
}
