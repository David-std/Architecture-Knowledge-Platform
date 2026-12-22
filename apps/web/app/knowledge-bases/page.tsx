import Link from "next/link";
import {
  Empty,
  PageHeader,
  Row,
  Rows,
  Status,
  TechDetails,
} from "../components/ui";
import { akp, akpOptional } from "../../lib/api";
import { indexState, type IndexRevision } from "../../lib/knowledge-base";
import { dateText } from "../../lib/knowledge-words";
import { dateTimeLabel } from "../../lib/labels";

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
    <main>
      <PageHeader
        title="Bases de conocimiento"
        description="Cada base reúne los documentos aprobados de un equipo o tema. Dentro ves qué contiene, pruebas cómo busca y ajustas cómo responde."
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
      ) : (
        <Rows>
          {vaults.map((vault, position) => {
            const state = indexState(
              indexes?.indexes.find((index) => index.vault_id === vault.id),
            );
            const total = totals[position]?.total;
            const imported = dateText(vault.last_imported_at);
            const href = `/knowledge-bases/${encodeURIComponent(vault.id)}`;
            return (
              <Row
                key={vault.id}
                title={<Link href={href}>{vault.name}</Link>}
                status={
                  indexes ? (
                    <Status tone={state.tone}>{state.label}</Status>
                  ) : null
                }
                summary={indexes ? state.detail : null}
                meta={[
                  total === undefined
                    ? null
                    : `${total} ${total === 1 ? "documento" : "documentos"}`,
                  vault.read_only
                    ? "Los cambios se publican al aprobarlos; la carpeta de origen no se toca"
                    : "Los cambios se publican al aprobarlos",
                  imported
                    ? `Importada por última vez el ${dateTimeLabel(imported)}`
                    : null,
                ]}
                detail={
                  <TechDetails
                    items={[
                      ["Identificador", vault.id],
                      ["Clave", vault.vault_key],
                      ["Versión", vault.current_revision],
                    ]}
                  />
                }
                action={
                  <span className="actions">
                    <Link
                      className="button"
                      href={href}
                      aria-label={`Abrir ${vault.name}`}
                    >
                      Abrir
                    </Link>
                    <Link
                      className="button-primary"
                      href={`/ask?vaultId=${encodeURIComponent(vault.id)}`}
                      aria-label={`Preguntar a ${vault.name}`}
                    >
                      Preguntar
                    </Link>
                  </span>
                }
              />
            );
          })}
        </Rows>
      )}
    </main>
  );
}
