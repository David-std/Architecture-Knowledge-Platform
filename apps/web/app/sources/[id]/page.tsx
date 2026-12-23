import { may, type SignedIn } from "../../../lib/permissions";
import { RawData } from "../../components/raw-data";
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
    locator?.page ? `página ${String(locator.page)}` : null,
    locator?.sheet ? `hoja ${String(locator.sheet)}` : null,
    locator?.timestamp_start !== undefined
      ? `del segundo ${String(locator.timestamp_start)} al ${String(locator.timestamp_end ?? "?")}`
      : null,
  ].filter(Boolean);
  return parts.join(", ") || "sin posición registrada";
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
  }>;
}) {
  const { id } = await params;
  const { result: actionResult, resaltar, evidencia } = await searchParams;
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
              label: `Por qué parece «${documentTypeLabel(label.kind)}»`,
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
        "Evidencia citada",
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
      <PageHeader
        title={source.title || "Documento sin título"}
        help="El original y lo que se leyó de él. No es conocimiento aprobado."
        state={
          <>
            <Authority kind="source" />
            <Status tone={state.tone}>{state.label}</Status>
            <span>{mediaLabel(source.media_type)}</span>
            {added ? <span>Añadida el {dateTimeLabel(added)}</span> : null}
          </>
        }
        actions={
          pending ? (
            <Link
              className="button-primary"
              href={`/reviews/${encodeURIComponent(pending.id)}`}
            >
              Revisar la propuesta
            </Link>
          ) : null
        }
      />

      <SourceViewer
        sourceId={source.id}
        mediaType={source.media_type}
        title={source.title || id}
        fragments={artifactFragments(
          result.artifacts[0]?.document_artifact ?? {},
        )}
        passages={passages}
        initialHighlight={initialHighlight}
      />

      <div className={classification ? "source-below" : undefined}>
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
          title="Qué salió de esta fuente"
          help="Las propuestas que se hicieron con ella y los documentos que se apoyan en ella."
        >
          {result.reviews.length || result.descendants.length ? (
            <Rows>
              {result.reviews.map((review) => (
                <Row
                  key={review.id}
                  title={
                    <Link href={`/reviews/${encodeURIComponent(review.id)}`}>
                      Propuesta para incorporar esta fuente
                    </Link>
                  }
                  status={
                    review.status === "PENDING" ? (
                      <Status tone="attention">Espera revisión</Status>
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
                      ? `Creada el ${dateTimeLabel(review.created_at)}`
                      : null,
                  ]}
                  detail={
                    <TechDetails
                      items={[
                        ["Revisión", review.id],
                        ["Versión de partida", review.base_commit],
                        ["Versión propuesta", review.head_commit],
                        ["Versión publicada", review.merged_commit],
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
                          ["Documento", document.id],
                          ["Versión", document.current_revision],
                        ]}
                      />
                    }
                  />
                );
              })}
            </Rows>
          ) : (
            <p className="muted">
              Todavía no hay propuestas ni documentos que salgan de ella.
            </p>
          )}
        </Section>
      </div>

      <Section
        id="source-reading"
        title="Cómo se leyó"
        help="Detalles técnicos de la lectura automática y de los pasajes guardados para poder citarlos."
      >
        {result.artifacts.length ? (
          result.artifacts.map((artifact) => (
            <Artifact key={artifact.id} artifact={artifact} />
          ))
        ) : (
          <Notice role="status">
            <p>
              Todavía no hay una lectura guardada de este documento. Su estado
              está en <Link href="/jobs">Procesamiento</Link>.
            </p>
          </Notice>
        )}
        <div className="row-detail">
          <EvidenceDetails evidence={result.evidence} />
          <TechDetails
            summary="Datos del archivo"
            items={[
              ["Identificador", source.id],
              ["Tipo de archivo", source.media_type],
              [
                "Tamaño",
                `${formatBytes(source.byte_size)} (${source.byte_size} bytes)`,
              ],
              ["Huella SHA-256", source.sha256],
              ["Estado", source.status],
            ]}
          >
            <RawData
              name="Datos añadidos al subirla"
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
      [document.headings, "título", "títulos"],
      [document.paragraphs, "párrafo", "párrafos"],
      [tables, "tabla", "tablas"],
      [figures, "figura", "figuras"],
      [document.equations, "ecuación", "ecuaciones"],
    ] as const
  ).flatMap(([items, one, many]) =>
    items?.length ? [`${items.length} ${items.length === 1 ? one : many}`] : [],
  );
  return (
    <article className="section-body">
      <h3>
        Leído con {artifact.extractor} {artifact.extractor_version}
      </h3>
      <p className="muted">
        {found.length
          ? `Se encontraron ${found.join(", ")}.`
          : "No se encontró contenido legible."}
      </p>
      {tables.length ? (
        <details>
          <summary>Tablas leídas ({tables.length})</summary>
          {tables.slice(0, 4).map((table, tableIndex) => (
            <div key={table.id ?? tableIndex}>
              <p className="muted">
                Tabla {tableIndex + 1}, {locatorLabel(table.locator)}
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
              Se muestran las primeras 4 tablas y 10 filas de cada una. El resto
              está en los datos completos de la lectura.
            </p>
          ) : null}
        </details>
      ) : null}
      {figures.length ? (
        <details>
          <summary>Figuras encontradas ({figures.length})</summary>
          <Rows>
            {figures.slice(0, 6).map((figure, index) => {
              const metadata = scalarMetadata(figure.metadata);
              return (
                <Row
                  key={figure.id ?? index}
                  title={`Figura ${index + 1}`}
                  summary={figure.text || "Sin texto ni pie de figura."}
                  meta={[locatorLabel(figure.locator)]}
                  detail={<TechDetails items={metadata} />}
                />
              );
            })}
          </Rows>
          {figures.length > 6 ? (
            <p className="muted">
              Se muestran 6 de {figures.length} figuras. El resto está en los
              datos completos de la lectura.
            </p>
          ) : null}
        </details>
      ) : null}
      <TechDetails
        summary="Lectura completa"
        items={[
          ["Lectura", artifact.id],
          ["Calidad declarada", artifact.quality],
          ["Clase", artifact.kind],
          ["Avisos", document.warnings?.join(", ")],
          ["Huella del original", artifact.source_hash],
          ["Huella del contenido", artifact.structured_content_hash],
        ]}
      >
        <RawData
          name="Lectura completa"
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
      <p className="muted">Todavía no hay pasajes guardados para citar.</p>
    );
  return (
    <TechDetails summary={`Pasajes guardados para citar (${evidence.length})`}>
      <Rows>
        {evidence.map((row) => (
          <Row
            key={row.id}
            title={`Pasaje, ${locatorLabel(row.locator)}`}
            summary={row.excerpt}
            detail={
              <TechDetails
                items={[
                  ["Evidencia", row.id],
                  ["Estado de revisión", row.review_status],
                  ["Huella del pasaje", row.content_hash],
                ]}
              />
            }
          />
        ))}
      </Rows>
    </TechDetails>
  );
}
