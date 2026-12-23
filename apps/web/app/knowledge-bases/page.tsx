import { ArtworkCover } from "../components/artwork-cover";
import Link from "next/link";
import {
  Authority,
  Empty,
  PageHeader,
  Status,
  TechDetails,
} from "../components/ui";
import { isReviewed, trustLabel } from "../../lib/answer";
import { akp, akpOptional } from "../../lib/api";
import { indexState, type IndexRevision } from "../../lib/knowledge-base";
import { dateText, documentTypeLabel } from "../../lib/knowledge-words";
import { relativeTime, timeAgo } from "../../lib/labels";

interface Vault {
  id: string;
  name: string;
  vault_key: string;
  read_only: boolean;
  current_revision: string | null;
  last_imported_at: string | null;
}

interface DocumentList {
  total: number;
  documents: Array<{
    id: string;
    title: string;
    path: string;
    type: string;
    trust_tier: string;
    updated_at?: unknown;
  }>;
}

export default async function KnowledgeBasesPage() {
  const [{ vaults }, indexes] = await Promise.all([
    akp<{ vaults: Vault[] }>("/v1/vaults"),
    akpOptional<{ indexes: IndexRevision[] }>("/v1/indexes"),
  ]);
  // One base is shown with its first documents; several, as a table.
  const only = vaults.length === 1;
  const lists = await Promise.all(
    vaults.map((vault) =>
      akpOptional<DocumentList>(
        `/v1/vaults/${encodeURIComponent(vault.id)}/documents?limit=${only ? 12 : 1}`,
      ),
    ),
  );
  const stateOf = (vault: Vault) =>
    indexes
      ? indexState(indexes.indexes.find((index) => index.vault_id === vault.id))
      : null;
  return (
    <main>
      <PageHeader
        title="Bases de conocimiento"
        help="Cada base reúne los documentos aprobados de un equipo o tema."
        actions={
          <Link className="button" href="/ingest">
            Añadir fuentes
          </Link>
        }
      />
      {vaults.length === 0 ? (
        <Empty>
          Todavía no tienes acceso a ninguna base. Pídeselo a quien administra
          el equipo.
        </Empty>
      ) : only ? (
        <OneBase
          vault={vaults[0]!}
          state={stateOf(vaults[0]!)}
          list={lists[0] ?? null}
        />
      ) : (
        <table className="stack-table">
          <thead>
            <tr>
              <th>Base</th>
              <th>Búsqueda</th>
              <th className="is-number">Documentos</th>
              <th className="is-number">Última importación</th>
              <th>
                <span className="visually-hidden">Acciones</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {vaults.map((vault, position) => {
              const state = stateOf(vault);
              const imported = dateText(vault.last_imported_at);
              return (
                <tr key={vault.id}>
                  <td data-label="Base">
                    <Link className="cell-title" href={baseHref(vault)}>
                      {vault.name}
                    </Link>
                    <span className="cell-support">{vault.vault_key}</span>
                  </td>
                  <td data-label="Búsqueda">
                    {state ? (
                      <Status tone={state.tone}>{state.label}</Status>
                    ) : (
                      "No visible para tu cuenta"
                    )}
                  </td>
                  <td className="is-number" data-label="Documentos">
                    {lists[position]?.total ?? "—"}
                  </td>
                  <td className="is-number" data-label="Última importación">
                    {imported ? relativeTime(imported) : "—"}
                  </td>
                  <td className="is-action">
                    <Link
                      className="button"
                      href={`/ask?vaultId=${encodeURIComponent(vault.id)}`}
                      aria-label={`Preguntar a ${vault.name}`}
                    >
                      Preguntar
                    </Link>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </main>
  );
}

/** The most recent change among the documents shown. */
function lastChange(list: DocumentList): string {
  const last = list.documents
    .map((document) => dateText(document.updated_at) ?? "")
    .sort()
    .at(-1);
  return last ? timeAgo(last) : "—";
}

const baseHref = (vault: Vault) =>
  `/knowledge-bases/${encodeURIComponent(vault.id)}`;

function OneBase({
  vault,
  state,
  list,
}: {
  vault: Vault;
  state: ReturnType<typeof indexState> | null;
  list: DocumentList | null;
}) {
  const href = baseHref(vault);
  const imported = dateText(vault.last_imported_at);
  const more = (list?.total ?? 0) - (list?.documents.length ?? 0);
  return (
    <div className="base-only">
      <section className="base-hero" aria-labelledby="base-name">
        <ArtworkCover className="base-hero-cover" />
        <div className="base-hero-text">
          <div>
            <h2 id="base-name">
              <Link href={href}>{vault.name}</Link>
            </h2>
            {state ? <Status tone={state.tone}>{state.label}</Status> : null}
          </div>
          <dl className="figures">
            <div>
              <dt>Documentos aprobados</dt>
              <dd>{list?.total ?? "—"}</dd>
            </div>
            {list?.documents[0] ? (
              <div>
                <dt>Último cambio</dt>
                <dd>{lastChange(list)}</dd>
              </div>
            ) : null}
            {imported ? (
              <div>
                <dt>Importada</dt>
                <dd>{timeAgo(imported)}</dd>
              </div>
            ) : null}
          </dl>
          <span className="actions">
            <Link
              className="button-primary"
              href={`/ask?vaultId=${encodeURIComponent(vault.id)}`}
            >
              Preguntar a esta base
            </Link>
            <Link className="button" href={href}>
              Abrir la base
            </Link>
          </span>
        </div>
      </section>
      <section aria-label="Documentos">
        {list?.documents.length ? (
          <>
            <table className="stack-table">
              <thead>
                <tr>
                  <th>Documento</th>
                  <th>Estado</th>
                  <th className="is-number">Actualizado</th>
                </tr>
              </thead>
              <tbody>
                {list.documents.map((document) => {
                  const updated = dateText(document.updated_at);
                  const reviewed = isReviewed(document.trust_tier);
                  return (
                    <tr key={document.id}>
                      <td data-label="Documento">
                        <Link
                          className="cell-title"
                          href={`/documents/${encodeURIComponent(document.id)}`}
                        >
                          {document.title || document.path}
                        </Link>
                        <span className="cell-support">
                          {documentTypeLabel(document.type)}
                        </span>
                      </td>
                      <td data-label="Estado">
                        <Authority
                          kind={reviewed ? "approved" : "draft"}
                          label={
                            reviewed
                              ? undefined
                              : trustLabel(document.trust_tier)
                          }
                        />
                      </td>
                      <td className="is-number" data-label="Actualizado">
                        {updated ? timeAgo(updated) : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {more > 0 ? (
              <p>
                <Link href={href}>
                  {more === 1
                    ? "Ver el otro documento"
                    : `Ver los otros ${more} documentos`}
                </Link>
              </p>
            ) : null}
          </>
        ) : list ? (
          <Empty
            action={
              <Link className="button" href="/ingest">
                Añadir la primera fuente
              </Link>
            }
          >
            Todavía no tiene documentos aprobados.
          </Empty>
        ) : null}
      </section>
      <aside className="base-about" aria-label="Estado y ajustes de la base">
        <dl className="aside-facts">
          <div>
            <dt>Búsqueda</dt>
            <dd>
              {state ? (
                <>
                  <Status tone={state.tone}>{state.label}</Status>
                  <p>{state.detail}</p>
                  <Link href={`${href}?tab=retrieval`}>Probar la búsqueda</Link>
                </>
              ) : (
                "No visible para tu cuenta."
              )}
            </dd>
          </div>
          <div>
            <dt>Cómo se cambia</dt>
            <dd>
              <p>
                Los cambios se publican al aprobarlos.
                {vault.read_only ? " La carpeta de origen no se toca." : ""}
              </p>
              <Link href="/author">Proponer conocimiento</Link>
            </dd>
          </div>
          <div>
            <dt>Ajustes</dt>
            <dd>
              <Link href={`${href}?tab=settings`}>Configuración</Link>
              <Link href={`${href}?tab=security`}>Seguridad</Link>
            </dd>
          </div>
        </dl>
        <TechDetails
          items={[
            ["Identificador", vault.id],
            ["Clave", vault.vault_key],
            ["Versión", vault.current_revision],
          ]}
        />
      </aside>
    </div>
  );
}
