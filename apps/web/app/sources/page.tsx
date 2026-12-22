import Link from "next/link";
import {
  Authority,
  Empty,
  PageHeader,
  Row,
  Rows,
  Section,
  Status,
  TechDetails,
} from "../components/ui";
import { akp, akpOptional } from "../../lib/api";
import { formatBytes } from "../../lib/ingest";
import { dateText, mediaLabel, sourceState } from "../../lib/knowledge-words";
import { dateTimeLabel } from "../../lib/labels";

interface SourceRow {
  id: string;
  title?: string | null;
  media_type?: string | null;
  sha256: string;
  byte_size?: number | string | null;
  status: string;
  vault_id?: string | null;
  created_at?: unknown;
}

interface ReviewRow {
  id: string;
  status: string;
  impact_manifest?: { sourceId?: unknown } | null;
}

export default async function SourcesPage() {
  const [{ sources }, reviews, registry] = await Promise.all([
    akp<{ sources: SourceRow[] }>("/v1/sources"),
    akpOptional<{ reviews: ReviewRow[] }>("/v1/reviews"),
    akpOptional<{ vaults: Array<{ id: string; name: string }> }>("/v1/vaults"),
  ]);
  const pendingReview = new Map(
    (reviews?.reviews ?? [])
      .filter((review) => review.status === "PENDING")
      .map((review) => [String(review.impact_manifest?.sourceId), review.id]),
  );
  const bases = new Map(
    (registry?.vaults ?? []).map((vault) => [vault.id, vault.name]),
  );
  return (
    <main>
      <PageHeader
        title="Fuentes"
        description="Los documentos originales que se han añadido. Se guardan sin cambios y no son conocimiento aprobado: de cada uno sale una propuesta que alguien revisa."
        actions={
          <Link className="button-primary" href="/ingest">
            Añadir fuentes
          </Link>
        }
      />
      <Section
        id="sources-list"
        title={`Añadidas (${sources.length})`}
        description={
          sources.length >= 100
            ? "Se muestran las 100 más recientes."
            : "Primero las más recientes."
        }
      >
        {sources.length ? (
          <Rows>
            {sources.map((source) => {
              const state = sourceState(source.status);
              const review = pendingReview.get(source.id);
              const added = dateText(source.created_at);
              const name = source.title || "Documento sin título";
              const href = `/sources/${encodeURIComponent(source.id)}`;
              return (
                <Row
                  key={source.id}
                  title={<Link href={href}>{name}</Link>}
                  status={
                    <>
                      <Authority kind="source" />
                      {review ? (
                        <Status tone="attention">
                          Su propuesta espera revisión
                        </Status>
                      ) : (
                        <Status tone={state.tone}>{state.label}</Status>
                      )}
                    </>
                  }
                  meta={[
                    mediaLabel(source.media_type),
                    source.vault_id ? bases.get(source.vault_id) : null,
                    added ? `Añadida el ${dateTimeLabel(added)}` : null,
                  ]}
                  detail={
                    <TechDetails
                      items={[
                        ["Identificador", source.id],
                        ["Tipo de archivo", source.media_type],
                        [
                          "Tamaño",
                          Number(source.byte_size)
                            ? `${formatBytes(Number(source.byte_size))} (${source.byte_size} bytes)`
                            : null,
                        ],
                        ["Huella SHA-256", source.sha256],
                        ["Estado", source.status],
                      ]}
                    />
                  }
                  action={
                    <span className="actions">
                      <Link
                        className="button"
                        href={href}
                        aria-label={`Leer: ${name}`}
                      >
                        Leer
                      </Link>
                      {review ? (
                        <Link
                          className="button"
                          href={`/reviews/${encodeURIComponent(review)}`}
                          aria-label={`Revisar la propuesta de ${name}`}
                        >
                          Revisar la propuesta
                        </Link>
                      ) : null}
                    </span>
                  }
                />
              );
            })}
          </Rows>
        ) : (
          <Empty
            action={
              <Link className="button" href="/ingest">
                Añadir la primera
              </Link>
            }
          >
            Todavía no hay fuentes en las bases a las que tienes acceso.
          </Empty>
        )}
      </Section>
    </main>
  );
}
