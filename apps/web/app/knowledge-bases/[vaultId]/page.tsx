import Link from "next/link";
import { notFound } from "next/navigation";
import { akp, akpOptional } from "../../../lib/api";
import { trustLabel, isReviewed } from "../../../lib/answer";
import {
  formatDate,
  indexState,
  pageNumber,
  retrievalChannels,
  type IndexRevision,
} from "../../../lib/knowledge-base";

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
  }>;
}) {
  const { vaultId } = await params;
  const query = await searchParams;
  const tab = query.tab === "retrieval" ? "retrieval" : "documents";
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

  return (
    <main id="main-content" className="kb-page">
      <header className="kb-header">
        <div>
          <h1>{vault.name}</h1>
          <p>
            <span className={`kb-state is-${state.tone}`}>{state.label}</span>{" "}
            {state.detail}
          </p>
        </div>
        <Link
          className="kb-action"
          href={`/ask?vaultId=${encodeURIComponent(vault.id)}`}
        >
          Preguntar a esta base
        </Link>
      </header>
      <div className="kb-tabs" role="tablist" aria-label="Vistas de la base">
        <Link
          role="tab"
          aria-selected={tab === "documents"}
          className={tab === "documents" ? "is-active" : undefined}
          href={base}
        >
          Documentos
        </Link>
        <Link
          role="tab"
          aria-selected={tab === "retrieval"}
          className={tab === "retrieval" ? "is-active" : undefined}
          href={`${base}?tab=retrieval`}
        >
          Prueba de recuperación
        </Link>
      </div>
      {tab === "documents" ? (
        <Documents
          vault={vault}
          filter={query.q ?? ""}
          page={pageNumber(query.page)}
          base={base}
        />
      ) : (
        <RetrievalTest
          vault={vault}
          question={(query.test ?? "").trim()}
          base={base}
        />
      )}
    </main>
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
    <section aria-label="Documentos">
      <form className="kb-filter" action={base} method="get">
        <label htmlFor="kb-q">Filtrar por ruta o título</label>
        <input
          id="kb-q"
          name="q"
          defaultValue={filter}
          placeholder="Por ejemplo: architecture"
        />
        <button type="submit">Filtrar</button>
      </form>
      <p className="kb-count">
        {list.total} documento{list.total === 1 ? "" : "s"}
        {filter ? ` que contienen «${filter}»` : ""}
      </p>
      {list.documents.length ? (
        <table className="kb-table">
          <thead>
            <tr>
              <th scope="col">Documento</th>
              <th scope="col">Tipo</th>
              <th scope="col">Estado</th>
              <th scope="col">Actualizado</th>
            </tr>
          </thead>
          <tbody>
            {list.documents.map((doc) => (
              <tr key={doc.id}>
                <td>
                  <Link
                    className="kb-path"
                    href={`/knowledge/${encodeURIComponent(doc.id)}`}
                  >
                    {doc.path}
                  </Link>
                </td>
                <td>{doc.type}</td>
                <td>
                  <span
                    className={
                      isReviewed(doc.trust_tier)
                        ? "kb-trust"
                        : "kb-trust is-unreviewed"
                    }
                  >
                    {trustLabel(doc.trust_tier)}
                  </span>
                  {doc.lifecycle !== "ACTIVE"
                    ? ` · ${doc.lifecycle.toLowerCase()}`
                    : ""}
                </td>
                <td>{formatDate(doc.updated_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="kb-empty">No hay documentos que coincidan.</p>
      )}
      {pages > 1 ? (
        <nav className="kb-pager" aria-label="Páginas">
          {page > 1 ? (
            <Link href={pageLink(page - 1)}>Anterior</Link>
          ) : (
            <span />
          )}
          <span>
            Página {page} de {pages}
          </span>
          {page < pages ? (
            <Link href={pageLink(page + 1)}>Siguiente</Link>
          ) : (
            <span />
          )}
        </nav>
      ) : null}
    </section>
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
    <section aria-label="Prueba de recuperación">
      <p className="kb-help">
        Comprueba qué fragmentos llegarían a una respuesta para una pregunta, en
        qué orden y por qué canal se encontraron. No genera respuesta.
      </p>
      <form className="kb-filter" action={base} method="get">
        <input type="hidden" name="tab" value="retrieval" />
        <label htmlFor="kb-test">Pregunta de prueba</label>
        <input
          id="kb-test"
          name="test"
          defaultValue={question}
          placeholder="Escribe una pregunta"
        />
        <button type="submit">Probar</button>
      </form>
      {result ? (
        hits.length ? (
          <ol className="kb-hits">
            {hits.map((hit, index) => (
              <li key={`${hit.documentId}:${hit.unitId ?? index}`}>
                <div className="kb-hit-head">
                  <span className="kb-rank">{index + 1}</span>
                  <Link
                    className="kb-path"
                    href={`/knowledge/${encodeURIComponent(hit.documentId)}`}
                  >
                    {hit.document?.path ?? hit.title}
                  </Link>
                  <span
                    className={
                      isReviewed(hit.trust)
                        ? "kb-trust"
                        : "kb-trust is-unreviewed"
                    }
                  >
                    {trustLabel(hit.trust)}
                  </span>
                </div>
                <p className="kb-excerpt">{hit.excerpt}</p>
                <p className="kb-channels">
                  {retrievalChannels(hit.reasons).join(" · ") ||
                    "Sin canal registrado"}
                </p>
              </li>
            ))}
          </ol>
        ) : (
          <p className="kb-empty">
            Ningún fragmento autorizado coincide con la pregunta.
          </p>
        )
      ) : null}
    </section>
  );
}
