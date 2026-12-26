import { IfMay } from "../components/if-may";
import { NoBase } from "../components/no-base";
import { t } from "../../lib/i18n";
import { ArtworkCover } from "../components/artwork-cover";
import { Icon } from "../components/icons";
import Link from "next/link";
import {
  Authority,
  Empty,
  PageHeader,
  Status,
  TechDetails,
} from "../components/ui";
import { isReviewed, trustLabel } from "../../lib/answer";
import { akpOptional, akpVaults } from "../../lib/api";
import { indexState, type IndexRevision } from "../../lib/knowledge-base";
import { dateText, documentTypeLabel } from "../../lib/knowledge-words";
import type { BaseCover } from "../../lib/reading-room";
import { relativeTime, timeAgo } from "../../lib/labels";

interface Vault {
  id: string;
  name: string;
  vault_key: string;
  read_only: boolean;
  current_revision: string | null;
  last_imported_at: string | null;
  cover?: BaseCover | null;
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
    akpVaults<Vault>(),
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
        title={t("Bases de conocimiento")}
        help={t(
          "Cada base reúne los documentos aprobados de un equipo o tema.",
        )}
        actions={
          <IfMay permission="source:write">
            <Link className="button" href="/ingest">
              {t("Añadir fuentes")}
            </Link>
          </IfMay>
        }
      />
      {vaults.length === 0 ? (
        <NoBase scene="lookout" />
      ) : only ? (
        <OneBase
          vault={vaults[0]!}
          state={stateOf(vaults[0]!)}
          list={lists[0] ?? null}
        />
      ) : vaults.length <= 6 ? (
        <ul className="base-cards">
          {vaults.map((vault, position) => {
            const state = stateOf(vault);
            const list = lists[position] ?? null;
            return (
              <li key={vault.id}>
                <ArtworkCover
                  base={vault.id}
                  cover={vault.cover}
                  className="base-hero-cover"
                />
                <div>
                  <h2>
                    <Link href={baseHref(vault)}>{vault.name}</Link>
                  </h2>
                  {state ? (
                    <Status tone={state.tone}>{state.label}</Status>
                  ) : null}
                  <dl className="figures">
                    <div>
                      <dt>{t("Documentos aprobados")}</dt>
                      <dd>{list?.total ?? "—"}</dd>
                    </div>
                    {list?.documents[0] ? (
                      <div>
                        <dt>{t("Último cambio")}</dt>
                        <dd>{lastChange(list)}</dd>
                      </div>
                    ) : null}
                  </dl>
                  <span className="actions">
                    <Link
                      className="button-primary"
                      href={`/ask?vaultId=${encodeURIComponent(vault.id)}`}
                      aria-label={t`Preguntar a ${vault.name}`}
                    >
                      {t("Preguntar")}
                    </Link>
                    <Link className="button" href={baseHref(vault)}>
                      {t("Abrir la base")}
                    </Link>
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <table className="stack-table">
          <thead>
            <tr>
              <th>{t("Base")}</th>
              <th>{t("Búsqueda")}</th>
              <th className="is-number">{t("Documentos")}</th>
              {vaults.some((vault) => vault.last_imported_at) ? (
                <th className="is-number">{t("Última importación")}</th>
              ) : null}
              <th>
                <span className="visually-hidden">{t("Acciones")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {vaults.map((vault, position) => {
              const state = stateOf(vault);
              const imported = dateText(vault.last_imported_at);
              return (
                <tr key={vault.id}>
                  <td data-label={t("Base")}>
                    <Link className="cell-title" href={baseHref(vault)}>
                      {vault.name}
                    </Link>
                  </td>
                  <td data-label={t("Búsqueda")}>
                    {state ? (
                      <Status tone={state.tone}>{state.label}</Status>
                    ) : (
                      t("No visible para tu cuenta")
                    )}
                  </td>
                  <td className="is-number" data-label={t("Documentos")}>
                    {lists[position]?.total ?? "—"}
                  </td>
                  {vaults.some((each) => each.last_imported_at) ? (
                    <td
                      className="is-number"
                      data-label={t("Última importación")}
                    >
                      {imported ? relativeTime(imported) : "—"}
                    </td>
                  ) : null}
                  <td className="is-action">
                    <Link
                      className="button"
                      href={`/ask?vaultId=${encodeURIComponent(vault.id)}`}
                      aria-label={t`Preguntar a ${vault.name}`}
                    >
                      {t("Preguntar")}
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
        <ArtworkCover
          base={vault.id}
          cover={vault.cover}
          className="base-hero-cover"
        />
        <div className="base-hero-text">
          <div>
            <h2 id="base-name">
              <Link href={href}>{vault.name}</Link>
            </h2>
            {state ? <Status tone={state.tone}>{state.label}</Status> : null}
          </div>
          <dl className="figures">
            <div>
              <dt>{t("Documentos aprobados")}</dt>
              <dd>{list?.total ?? "—"}</dd>
            </div>
            {list?.documents[0] ? (
              <div>
                <dt>{t("Último cambio")}</dt>
                <dd>{lastChange(list)}</dd>
              </div>
            ) : null}
            {imported ? (
              <div>
                <dt>{t("Importada")}</dt>
                <dd>{timeAgo(imported)}</dd>
              </div>
            ) : null}
          </dl>
          <span className="actions">
            <Link
              className="button-primary"
              href={`/ask?vaultId=${encodeURIComponent(vault.id)}`}
            >
              {t("Preguntar a esta base")}
            </Link>
            <Link className="button" href={href}>
              {t("Abrir la base")}
            </Link>
          </span>
        </div>
      </section>
      <section aria-label={t("Documentos")}>
        {list?.documents.length ? (
          <>
            <table className="stack-table">
              <thead>
                <tr>
                  <th>{t("Documento")}</th>
                  <th>{t("Estado")}</th>
                  <th className="is-number">{t("Actualizado")}</th>
                </tr>
              </thead>
              <tbody>
                {list.documents.map((document) => {
                  const updated = dateText(document.updated_at);
                  const reviewed = isReviewed(document.trust_tier);
                  return (
                    <tr key={document.id}>
                      <td data-label={t("Documento")}>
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
                      <td data-label={t("Estado")}>
                        <Authority
                          kind={reviewed ? "approved" : "draft"}
                          label={
                            reviewed
                              ? undefined
                              : trustLabel(document.trust_tier)
                          }
                        />
                      </td>
                      <td className="is-number" data-label={t("Actualizado")}>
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
                    ? t("Ver el otro documento")
                    : t`Ver los otros ${more} documentos`}
                </Link>
              </p>
            ) : null}
          </>
        ) : list ? (
          <Empty
            action={
              <IfMay permission="source:write">
                <Link className="button" href="/ingest">
                  {t("Añadir la primera fuente")}
                </Link>
              </IfMay>
            }
          >
            {t("Todavía no tiene documentos aprobados.")}
          </Empty>
        ) : null}
      </section>
      <section className="base-about" aria-labelledby="base-more">
        <h2 id="base-more">{t("Llevar esta base")}</h2>
        <ul className="doors">
          {(
            [
              [
                "search",
                t("Probar la búsqueda"),
                state?.detail ?? t("No visible para tu cuenta."),
                `${href}?tab=retrieval`,
              ],
              [
                "draft",
                t("Proponer un cambio"),
                vault.read_only
                  ? t(
                      "Se publica al aprobarlo. La carpeta de origen no se toca.",
                    )
                  : t("Se publica cuando alguien lo aprueba."),
                "/author",
              ],
              [
                "settings",
                t("Configuración"),
                t("Cómo busca, con qué modelos y cómo responde."),
                `${href}?tab=settings`,
              ],
              [
                "policy",
                t("Seguridad"),
                t("Quién entra y qué documentos se han marcado."),
                `${href}?tab=security`,
              ],
            ] as const
          ).map(([icon, name, about, to]) => (
            <li key={to}>
              <Link href={to}>
                <span className="door-icon">
                  <Icon name={icon} size={20} />
                </span>
                <strong>{name}</strong>
                <span>{about}</span>
              </Link>
            </li>
          ))}
        </ul>
        <TechDetails
          items={[
            [t("Identificador"), vault.id],
            [t("Clave"), vault.vault_key],
            [t("Versión"), vault.current_revision],
          ]}
        />
      </section>
    </div>
  );
}
