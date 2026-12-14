import Link from "next/link";
import { akp, akpOptional } from "../../../lib/api";
import {
  ClassificationPanel,
  type ClassificationView,
} from "./classification-panel";
import { artifactFragments, formatBytes } from "../../../lib/ingest";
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

function locatorLabel(locator: Record<string, unknown>): string {
  const parts = [
    locator.kind,
    locator.page ? `p.${locator.page}` : null,
    locator.sheet ? `sheet ${locator.sheet}` : null,
    locator.timestamp_start !== undefined
      ? `${locator.timestamp_start}s–${locator.timestamp_end ?? "?"}s`
      : null,
  ].filter(Boolean);
  return parts.join(" · ") || "locator";
}

function scalarMetadata(
  metadata: Record<string, unknown> | undefined,
): Array<[string, string]> {
  if (!metadata) return [];
  return Object.entries(metadata)
    .filter(
      ([, value]) =>
        typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "boolean",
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
  const result = await akp<SourceResponse>(`/v1/operator/sources/${id}`);
  const classification = await akpOptional<ClassificationView>(
    `/v1/sources/${encodeURIComponent(id)}/classification`,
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
              label: `Evidencia del tipo ${label.kind}`,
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

  return (
    <main id="main-content" className="source-page">
      <header className="kb-header">
        <div>
          <h1>{source.title || id}</h1>
          <p>
            <span className="kb-state is-muted">{source.status}</span>{" "}
            {source.media_type} · {formatBytes(source.byte_size)} ·{" "}
            {result.evidence.length} evidencia
            {result.evidence.length === 1 ? "" : "s"} · huella{" "}
            <code title={source.sha256}>{source.sha256.slice(0, 12)}</code>
          </p>
        </div>
      </header>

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

      {classification ? (
        <ClassificationPanel
          sourceId={source.id}
          mediaType={source.media_type}
          view={classification}
          result={actionResult}
        />
      ) : null}

      <h2>Extracción estructurada</h2>
      {result.artifacts.length ? (
        result.artifacts.map((artifact) => {
          const document = artifact.document_artifact ?? {};
          const preview = [
            ...(document.headings ?? []),
            ...(document.paragraphs ?? []),
          ]
            .filter((item) => item.text)
            .slice(0, 8);
          return (
            <article
              className="card"
              key={artifact.id}
              style={{ marginTop: 16 }}
            >
              <h3>
                {artifact.extractor} <small>{artifact.extractor_version}</small>
              </h3>
              <p>
                <span className="badge">{artifact.quality}</span>
                <span className="badge">{artifact.kind}</span>
              </p>
              {document.warnings?.length ? (
                <p className="muted">
                  Warnings: {document.warnings.join(" · ")}
                </p>
              ) : null}

              {preview.length ? (
                <>
                  <h3>Bloques</h3>
                  {preview.map((item, index) => (
                    <div key={item.id ?? index} style={{ marginBottom: 12 }}>
                      <span className="badge">{item.kind ?? "block"}</span>
                      {item.locator ? (
                        <small>{locatorLabel(item.locator)}</small>
                      ) : null}
                      <p>{item.text}</p>
                    </div>
                  ))}
                </>
              ) : (
                <p className="muted">
                  El artefacto no contiene preview textual.
                </p>
              )}

              {(document.tables ?? []).length ? (
                <>
                  <h3>Tablas</h3>
                  {(document.tables ?? [])
                    .slice(0, 4)
                    .map((table, tableIndex) => (
                      <div
                        key={table.id ?? tableIndex}
                        style={{ overflowX: "auto" }}
                      >
                        <p className="muted">
                          {table.locator
                            ? locatorLabel(table.locator)
                            : "table"}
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
                            {(table.rows ?? [])
                              .slice(0, 10)
                              .map((row, rowIndex) => (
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
                </>
              ) : null}

              {(document.figures ?? []).length ? (
                <>
                  <h3>Figuras</h3>
                  <div className="grid">
                    {(document.figures ?? [])
                      .slice(0, 6)
                      .map((figure, figureIndex) => {
                        const metadata = scalarMetadata(figure.metadata);
                        return (
                          <section
                            className="card"
                            key={figure.id ?? figureIndex}
                          >
                            <p>
                              <span className="badge">
                                {figure.kind ?? "figure"}
                              </span>
                              {figure.locator ? (
                                <small>{locatorLabel(figure.locator)}</small>
                              ) : null}
                            </p>
                            {figure.text ? (
                              <p>{figure.text}</p>
                            ) : (
                              <p className="muted">
                                Figura sin texto o caption extraído.
                              </p>
                            )}
                            {metadata.length ? (
                              <table>
                                <tbody>
                                  {metadata.map(([key, value]) => (
                                    <tr key={key}>
                                      <th>{key}</th>
                                      <td>{value}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            ) : (
                              <small className="muted">
                                Sin metadata escalar adicional.
                              </small>
                            )}
                          </section>
                        );
                      })}
                  </div>
                  {(document.figures ?? []).length > 6 ? (
                    <p className="muted">
                      Se muestran 6 de {document.figures?.length} figuras; el
                      artefacto completo permanece disponible para inspección.
                    </p>
                  ) : null}
                </>
              ) : null}
              {(document.equations ?? []).length ? (
                <p>
                  <strong>Ecuaciones:</strong> {document.equations?.length}
                </p>
              ) : null}
              <details>
                <summary>Inspeccionar artefacto JSON</summary>
                <pre>{JSON.stringify(artifact, null, 2)}</pre>
              </details>
            </article>
          );
        })
      ) : (
        <div className="card">Sin artefactos estructurados.</div>
      )}

      <h2>Evidencia</h2>
      {result.evidence.length ? (
        <table>
          <thead>
            <tr>
              <th>Locator</th>
              <th>Excerpt</th>
              <th>Review</th>
              <th>Hash</th>
            </tr>
          </thead>
          <tbody>
            {result.evidence.map((evidence) => (
              <tr key={evidence.id}>
                <td>{locatorLabel(evidence.locator)}</td>
                <td>{evidence.excerpt}</td>
                <td>{evidence.review_status}</td>
                <td>
                  <code>{evidence.content_hash.slice(0, 16)}…</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">Aún no hay evidencia persistida.</p>
      )}

      <div className="grid" style={{ marginTop: 20 }}>
        <section className="card">
          <h2>Conocimiento compilado</h2>
          {result.descendants.length ? (
            <ul>
              {result.descendants.map((document) => (
                <li key={document.id}>
                  <Link href={`/documents/${document.id}`}>
                    {document.title}
                  </Link>{" "}
                  <span className="badge">{document.type}</span>
                  <span className="badge">{document.lifecycle}</span>
                  <span className="badge">{document.trust_tier}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">Sin descendientes compilados.</p>
          )}
        </section>
        <section className="card">
          <h2>Revisiones relacionadas</h2>
          {result.reviews.length ? (
            <ul>
              {result.reviews.map((review) => (
                <li key={review.id}>
                  <Link href={`/reviews/${review.id}`}>
                    Revisión {review.id.slice(0, 8)}
                  </Link>{" "}
                  <span className="badge">{review.status}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">Sin revisiones relacionadas.</p>
          )}
        </section>
      </div>

      <details style={{ marginTop: 20 }}>
        <summary>Inspeccionar metadata JSON</summary>
        <pre>{JSON.stringify(source.metadata ?? {}, null, 2)}</pre>
      </details>
    </main>
  );
}
