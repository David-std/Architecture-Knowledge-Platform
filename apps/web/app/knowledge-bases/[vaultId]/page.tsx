import Link from "next/link";
import { notFound } from "next/navigation";
import { akp, akpOptional } from "../../../lib/api";
import { trustLabel, isReviewed } from "../../../lib/answer";
import {
  Authority,
  Empty,
  Notice,
  PageHeader,
  Row,
  Rows,
  Section,
  Status,
  TechDetails,
} from "../../components/ui";
import {
  dateText,
  documentTypeLabel,
  validityState,
} from "../../../lib/knowledge-words";
import { dateTimeLabel, timeAgo } from "../../../lib/labels";
import {
  indexState,
  pageNumber,
  retrievalChannels,
  type IndexRevision,
} from "../../../lib/knowledge-base";
import { isSuccessCode, resultMessage } from "../../../lib/settings";
import { overrideScreening } from "./actions";
import { RagSettings } from "./rag-settings";

interface Vault {
  id: string;
  space_id: string;
  name: string;
  vault_key: string;
  read_only: boolean;
}

interface DocumentRow {
  id: string;
  path: string;
  title: string;
  type: string;
  trust_tier: string;
  lifecycle: string;
  updated_at: string;
}

interface Hit {
  documentId: string;
  unitId?: string;
  title: string;
  document?: { path?: string };
  trust: string;
  score: number;
  excerpt: string;
  reasons: string[];
  rerankTrace?: { postRank?: number };
}

const PAGE_SIZE = 25;

export default async function KnowledgeBasePage({
  params,
  searchParams,
}: {
  params: Promise<{ vaultId: string }>;
  searchParams: Promise<{
    tab?: string;
    q?: string;
    page?: string;
    test?: string;
    result?: string;
  }>;
}) {
  const { vaultId } = await params;
  const query = await searchParams;
  const tab =
    query.tab === "retrieval" ||
    query.tab === "settings" ||
    query.tab === "security"
      ? query.tab
      : "documents";
  const { vaults } = await akp<{ vaults: Vault[] }>("/v1/vaults");
  const vault = vaults.find((item) => item.id === vaultId);
  if (!vault) notFound();
  const indexes = await akpOptional<{ indexes: IndexRevision[] }>(
    "/v1/indexes",
  );
  const state = indexState(
    indexes?.indexes.find((i) => i.vault_id === vault.id),
  );
  const base = `/knowledge-bases/${encodeURIComponent(vault.id)}`;

  const views = [
    ["documents", "Documentos", base],
    ["retrieval", "Probar la búsqueda", `${base}?tab=retrieval`],
    ["settings", "Configuración", `${base}?tab=settings`],
    ["security", "Seguridad", `${base}?tab=security`],
  ] as const;

  return (
    <main>
      <PageHeader
        title={vault.name}
        description={indexes ? state.detail : null}
        state={
          indexes ? <Status tone={state.tone}>{state.label}</Status> : null
        }
        actions={
          <>
            <Link
              className="button"
              href={`/ingest?vaultId=${encodeURIComponent(vault.id)}`}
            >
              Añadir fuentes
            </Link>
            <Link
              className="button-primary"
              href={`/ask?vaultId=${encodeURIComponent(vault.id)}`}
            >
              Preguntar a esta base
            </Link>
          </>
        }
      />
      <nav className="views" aria-label="Vistas de la base">
        {views.map(([id, label, href]) => (
          <Link
            key={id}
            href={href}
            aria-current={tab === id ? "page" : undefined}
          >
            {label}
          </Link>
        ))}
      </nav>
      <div className="view">
        {tab === "documents" ? (
          <Documents
            vault={vault}
            filter={query.q ?? ""}
            page={pageNumber(query.page)}
            base={base}
          />
        ) : tab === "retrieval" ? (
          <RetrievalTest
            vault={vault}
            question={(query.test ?? "").trim()}
            base={base}
          />
        ) : tab === "settings" ? (
          <RagSettings vault={vault} result={query.result} />
        ) : (
          <Security vault={vault} result={query.result} />
        )}
      </div>
    </main>
  );
}

/** Whether a document was approved, with the exact word when it was not. */
function Trust({ tier }: { tier: string }) {
  return isReviewed(tier) ? (
    <Authority kind="approved" />
  ) : (
    <Authority kind="draft" label={trustLabel(tier)} />
  );
}

async function Documents({
  vault,
  filter,
  page,
  base,
}: {
  vault: Vault;
  filter: string;
  page: number;
  base: string;
}) {
  const offset = (page - 1) * PAGE_SIZE;
  const list = await akp<{ documents: DocumentRow[]; total: number }>(
    `/v1/vaults/${encodeURIComponent(vault.id)}/documents?limit=${PAGE_SIZE}&offset=${offset}${
      filter ? `&q=${encodeURIComponent(filter)}` : ""
    }`,
  );
  const pages = Math.max(1, Math.ceil(list.total / PAGE_SIZE));
  const pageLink = (target: number) =>
    `${base}?page=${target}${filter ? `&q=${encodeURIComponent(filter)}` : ""}`;
  return (
    <>
      <form className="search-line" action={base} method="get">
        <label className="visually-hidden" htmlFor="kb-q">
          Filtrar por título o ruta
        </label>
        <input
          id="kb-q"
          name="q"
          type="search"
          defaultValue={filter}
          placeholder="Filtrar por título o ruta"
        />
        <button type="submit">Filtrar</button>
      </form>
      <Section
        id="kb-documents"
        title={`${list.total} ${list.total === 1 ? "documento" : "documentos"}${
          filter ? ` con «${filter}»` : ""
        }`}
        action={filter ? <Link href={base}>Quitar el filtro</Link> : null}
      >
        {list.documents.length ? (
          <table className="stack-table">
            <thead>
              <tr>
                <th>Documento</th>
                <th>Tipo</th>
                <th>Estado</th>
                <th className="is-number">Actualizado</th>
              </tr>
            </thead>
            <tbody>
              {list.documents.map((doc) => {
                const validity = validityState(doc.lifecycle);
                const updated = dateText(doc.updated_at);
                return (
                  <tr key={doc.id}>
                    <td data-label="Documento">
                      <Link
                        className="cell-title"
                        href={`/knowledge/${encodeURIComponent(doc.id)}`}
                      >
                        {doc.title || doc.path}
                      </Link>
                      <code className="cell-support">{doc.path}</code>
                    </td>
                    <td data-label="Tipo">{documentTypeLabel(doc.type)}</td>
                    <td data-label="Estado">
                      <Trust tier={doc.trust_tier} />{" "}
                      {doc.lifecycle !== "ACTIVE" ? (
                        <Status tone={validity.tone}>{validity.label}</Status>
                      ) : null}
                    </td>
                    <td className="is-number" data-label="Actualizado">
                      {updated ? (
                        <time
                          dateTime={updated}
                          data-tip={dateTimeLabel(updated)}
                        >
                          {timeAgo(updated)}
                        </time>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : filter ? (
          <Empty action={<Link href={base}>Ver todos los documentos</Link>}>
            Ningún documento contiene «{filter}» en su título o ruta.
          </Empty>
        ) : (
          <Empty
            action={
              <Link
                className="button"
                href={`/ingest?vaultId=${encodeURIComponent(vault.id)}`}
              >
                Añadir fuentes
              </Link>
            }
          >
            Esta base todavía no tiene documentos aprobados.
          </Empty>
        )}
        {pages > 1 ? (
          <nav className="pager" aria-label="Páginas">
            {page > 1 ? (
              <Link className="button" href={pageLink(page - 1)}>
                Anterior
              </Link>
            ) : (
              <span />
            )}
            <span>
              Página {page} de {pages}
            </span>
            {page < pages ? (
              <Link className="button" href={pageLink(page + 1)}>
                Siguiente
              </Link>
            ) : (
              <span />
            )}
          </nav>
        ) : null}
      </Section>
    </>
  );
}

async function RetrievalTest({
  vault,
  question,
  base,
}: {
  vault: Vault;
  question: string;
  base: string;
}) {
  const result = question
    ? await akp<{ hits?: Hit[]; exploratoryHits?: Hit[] }>("/v1/search", {
        method: "POST",
        body: JSON.stringify({
          query: question,
          spaceId: vault.space_id,
          vaultId: vault.id,
          vaultIds: [],
          federated: false,
          limit: 10,
        }),
      })
    : null;
  const hits = result
    ? [...(result.hits ?? []), ...(result.exploratoryHits ?? [])]
        .sort(
          (a, b) =>
            (a.rerankTrace?.postRank ?? Number.MAX_SAFE_INTEGER) -
              (b.rerankTrace?.postRank ?? Number.MAX_SAFE_INTEGER) ||
            b.score - a.score,
        )
        .slice(0, 10)
    : [];
  return (
    <>
      <p>
        Escribe una pregunta y verás qué pasajes se encontrarían, en qué orden y
        cómo. No redacta una respuesta ni cambia nada.
      </p>
      <form className="search-line" action={base} method="get">
        <input type="hidden" name="tab" value="retrieval" />
        <label className="visually-hidden" htmlFor="kb-test">
          Pregunta de prueba
        </label>
        <input
          id="kb-test"
          name="test"
          type="search"
          defaultValue={question}
          placeholder="Una pregunta que esta base debería responder"
        />
        <button type="submit" className="button-primary">
          Probar
        </button>
      </form>
      {result ? (
        <Section
          id="kb-test-result"
          title={
            hits.length
              ? `${hits.length} ${hits.length === 1 ? "pasaje encontrado" : "pasajes encontrados"}`
              : "No se encontró ningún pasaje"
          }
        >
          {hits.length ? (
            <ol className="results">
              {hits.map((hit, index) => (
                <li
                  className="hit"
                  key={`${hit.documentId}:${hit.unitId ?? index}`}
                >
                  <div>
                    <h3>
                      <span>{index + 1}</span>{" "}
                      <Link
                        href={`/knowledge/${encodeURIComponent(hit.documentId)}`}
                      >
                        {hit.title}
                      </Link>
                    </h3>
                    <p>{hit.excerpt}</p>
                  </div>
                  <div className="hit-side">
                    <Trust tier={hit.trust} />
                    <p>
                      {retrievalChannels(hit.reasons).length
                        ? `Encontrado por: ${retrievalChannels(hit.reasons).join(", ").toLowerCase()}`
                        : "No consta cómo se encontró"}
                    </p>
                    <TechDetails
                      items={[
                        ["Ruta", hit.document?.path],
                        ["Documento", hit.documentId],
                        ["Pasaje", hit.unitId],
                        ["Puntuación", String(hit.score)],
                        ["Motivos", hit.reasons.join(", ")],
                      ]}
                    />
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <Empty>
              Ningún pasaje al que tengas acceso coincide con la pregunta.
              Prueba con otras palabras o añade una fuente que trate el tema.
            </Empty>
          )}
        </Section>
      ) : null}
    </>
  );
}

interface ScreeningSummary {
  screener: { providerKind: string; model: string } | null;
  documents: number;
  screened: number;
  flagged: number;
  flaggedDocuments: Array<{
    documentId: string;
    path: string;
    screening: {
      outcome: string;
      reason?: string;
      decidedBy: "SCREENER" | "REVIEWER" | null;
      model?: string;
      screenedAt?: string;
    };
  }>;
}

async function Security({
  vault,
  result,
}: {
  vault: Vault;
  result: string | undefined;
}) {
  const summary = await akp<ScreeningSummary>(
    `/v1/vaults/${encodeURIComponent(vault.id)}/screening`,
  );
  const message = resultMessage(result);
  const pending = summary.documents - summary.screened;
  return (
    <>
      <p>
        Un modelo lee cada documento nuevo o modificado y marca el texto que
        intenta dar órdenes a los agentes que lo lean. Marcar no borra ni cambia
        nada: las respuestas citan esos documentos con aviso o, si así se elige
        en Configuración, los dejan fuera.
      </p>
      {message ? (
        <Notice tone={isSuccessCode(result) ? "ok" : "critical"} role="status">
          <p>{message}</p>
        </Notice>
      ) : null}
      <dl className="facts">
        <dt>Revisión automática</dt>
        <dd className="row-title">
          {summary.screener ? (
            <>
              <Status tone="ok">Activada</Status>
              <span className="muted">
                {summary.screener.model},{" "}
                {summary.screener.providerKind === "OLLAMA_LOCAL"
                  ? "un modelo local"
                  : "un modelo externo"}
              </span>
            </>
          ) : (
            <>
              <Status tone="attention">Desactivada</Status>
              <Link
                href={`/admin/models?space=${encodeURIComponent(vault.space_id)}`}
              >
                Asignar un modelo
              </Link>
            </>
          )}
        </dd>
        <dt>Documentos revisados</dt>
        <dd>
          {summary.screened} de {summary.documents}
          {pending > 0 && summary.screener ? `, ${pending} en espera` : ""}
        </dd>
        <dt>Documentos marcados</dt>
        <dd>{summary.flagged}</dd>
      </dl>
      <Section id="kb-flagged" title="Documentos marcados">
        {summary.flaggedDocuments.length ? (
          <Rows>
            {summary.flaggedDocuments.map((item) => {
              const decided = dateText(item.screening.screenedAt);
              return (
                <Row
                  key={item.documentId}
                  title={
                    <Link
                      href={`/knowledge/${encodeURIComponent(item.documentId)}`}
                    >
                      {item.path}
                    </Link>
                  }
                  status={<Status tone="critical">Marcado</Status>}
                  summary={item.screening.reason ?? "Sin motivo registrado"}
                  meta={[
                    item.screening.decidedBy === "REVIEWER"
                      ? "Lo decidió un revisor"
                      : `Lo marcó el modelo${item.screening.model ? ` ${item.screening.model}` : ""}`,
                    decided ? dateTimeLabel(decided) : null,
                  ]}
                  detail={
                    <form action={overrideScreening} className="note-line">
                      <input type="hidden" name="vaultId" value={vault.id} />
                      <input
                        type="hidden"
                        name="documentId"
                        value={item.documentId}
                      />
                      <input type="hidden" name="outcome" value="CLEAR" />
                      <label>
                        Nota del revisor
                        <input
                          name="note"
                          required
                          maxLength={500}
                          placeholder="Por qué no es un intento de controlar agentes"
                        />
                      </label>
                      <button type="submit">Quitar la marca</button>
                    </form>
                  }
                />
              );
            })}
          </Rows>
        ) : (
          <Empty>
            {summary.screener
              ? "Ningún documento está marcado."
              : "Con la revisión automática desactivada no se marca ningún documento. Eso no significa que se hayan comprobado."}
          </Empty>
        )}
      </Section>
    </>
  );
}
