import Link from "next/link";
import { akp, akpOptional } from "../../lib/api";
import {
  formatDate,
  indexState,
  type IndexRevision,
} from "../../lib/knowledge-base";

interface Vault {
  id: string;
  name: string;
  vault_key: string;
  read_only: boolean;
  current_revision: string | null;
  last_imported_at: string | null;
}

export default async function KnowledgeBasesPage() {
  const [{ vaults }, indexes] = await Promise.all([
    akp<{ vaults: Vault[] }>("/v1/vaults"),
    akpOptional<{ indexes: IndexRevision[] }>("/v1/indexes"),
  ]);
  const totals = await Promise.all(
    vaults.map((vault) =>
      akpOptional<{ total: number }>(
        `/v1/vaults/${encodeURIComponent(vault.id)}/documents?limit=1`,
      ),
    ),
  );
  return (
    <main id="main-content" className="kb-page">
      <header className="kb-header">
        <div>
          <h1>Bases de conocimiento</h1>
          <p>
            Cada base es un vault: documentos aprobados en Git, sus fuentes y
            los índices con los que se buscan y citan.
          </p>
        </div>
        <Link className="kb-action" href="/ingest">
          Añadir fuentes
        </Link>
      </header>
      {vaults.length === 0 ? (
        <p className="kb-empty">No tienes acceso a ninguna base todavía.</p>
      ) : (
        <table className="kb-table">
          <thead>
            <tr>
              <th scope="col">Nombre</th>
              <th scope="col">Documentos</th>
              <th scope="col">Búsqueda</th>
              <th scope="col">Modo</th>
              <th scope="col">Última importación</th>
            </tr>
          </thead>
          <tbody>
            {vaults.map((vault, position) => {
              const state = indexState(
                indexes?.indexes.find((index) => index.vault_id === vault.id),
              );
              return (
                <tr key={vault.id}>
                  <td>
                    <Link
                      href={`/knowledge-bases/${encodeURIComponent(vault.id)}`}
                    >
                      {vault.name}
                    </Link>
                    <span className="kb-key">{vault.vault_key}</span>
                  </td>
                  <td className="kb-number">
                    {totals[position]?.total ?? "—"}
                  </td>
                  <td>
                    <span
                      className={`kb-state is-${state.tone}`}
                      title={state.detail}
                    >
                      {state.label}
                    </span>
                  </td>
                  <td>
                    {vault.read_only
                      ? "Se publica por revisión; la carpeta de origen no se modifica"
                      : "Gestionado"}
                  </td>
                  <td>{formatDate(vault.last_imported_at)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </main>
  );
}
