import { t } from "../../lib/i18n";
import { Icon } from "../components/icons";
import { DateField } from "../components/date-field";
import { RawData } from "../components/raw-data";
import Link from "next/link";
import { Scene } from "../components/artwork-cover";
import { RelationPreview } from "./relation-preview";
import { akp, akpVaults } from "../../lib/api";
import { domainLabel } from "../../lib/knowledge-words";
import { dateTimeLabel } from "../../lib/labels";
import { selectVault, type VaultOption } from "../../lib/vault-scope";
import { Empty, Notice, PageHeader, TechDetails } from "../components/ui";
import { GraphExplorer, type OperatorGraph } from "./graph-explorer";

export default async function GraphPage({
  searchParams,
}: {
  searchParams: Promise<{ vaultId?: string; asOf?: string }>;
}) {
  const params = await searchParams;
  const registry = await akpVaults<VaultOption>();
  const selection = selectVault(registry.vaults ?? [], params.vaultId);
  const selected = selection.vault;
  const asOf = params.asOf?.trim() ?? "";
  const graphQuery = selected
    ? new URLSearchParams({
        vaultId: selected.id,
        limit: "1000",
        ...(asOf ? { asOf } : {}),
      })
    : null;
  let invalidDate = false;
  const graph = graphQuery
    ? await akp<OperatorGraph>(
        `/v1/operator/graph?${graphQuery.toString()}`,
      ).catch((error: unknown) => {
        if (
          error instanceof Error &&
          error.message.includes("INVALID_GRAPH_AS_OF")
        ) {
          invalidDate = true;
          return null;
        }
        throw error;
      })
    : null;
  const staleNodes =
    graph?.nodes.filter(
      (node) =>
        !["CURRENT", "FRESH", "READY"].includes(
          String(node.refresh_status).toUpperCase(),
        ),
    ) ?? [];
  const vaults = registry.vaults ?? [];

  return (
    <main>
      <PageHeader
        title={t("Relaciones")}
        help={t(
          "Con qué está conectado cada documento o elemento de código, y de dónde sale esa conexión.",
        )}
      />
      <form className="search-options graph-query">
        <label htmlFor="graph-base">
          <span className="field-name">{t("Base")}</span>
          <select
            id="graph-base"
            name="vaultId"
            defaultValue={selected?.id ?? ""}
            required
          >
            <option value="">{t("Elige una base")}</option>
            {vaults.map((vault) => (
              <option key={vault.id} value={vault.id}>
                {vault.name}
              </option>
            ))}
          </select>
        </label>
        <DateField
          key={asOf}
          label={t("Tal como era")}
          empty={t("Ahora")}
          name="asOf"
          defaultValue={asOf}
          max={new Date().toISOString().slice(0, 10)}
        />
        <button type="submit">{t("Ver relaciones")}</button>
      </form>

      {invalidDate ? (
        <Notice tone="attention" role="alert">
          <p>
            {t("La fecha «")}
            {asOf}
            {t("» no se entiende. Elige el día en el calendario.")}
          </p>
        </Notice>
      ) : null}
      {!selected ? (
        selection.status === "NO_AUTHORIZED_VAULT" ? (
          <Empty>
            {t(
              "Todavía no tienes acceso a ninguna base. Pídeselo a quien administra el equipo.",
            )}
          </Empty>
        ) : selection.status === "VAULT_NOT_VISIBLE" ? (
          <Notice tone="attention" role="alert">
            <p>
              {t("Esa base no existe o no tienes acceso a ella. Elige otra.")}
            </p>
          </Notice>
        ) : (
          <nav className="topics is-wide" aria-label={t("Bases")}>
            <ul>
              {vaults.map((vault) => (
                <li key={vault.id}>
                  <Link href={`/graph?vaultId=${encodeURIComponent(vault.id)}`}>
                    <strong>{vault.name}</strong>
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        )
      ) : null}

      {graph && selected ? (
        <>
          <p className="graph-scope" role="status">
            {scopeSentence(graph, selected.name)}
          </p>
          {graph.truncated ? (
            <Notice
              tone="attention"
              title={t("No está completo")}
              role="status"
            >
              <p>
                {t(
                  "Se alcanzó el límite de 1000 elementos. Que aquí no aparezca una relación no significa que no exista.",
                )}
              </p>
            </Notice>
          ) : null}
          {staleNodes.length ? (
            <Notice
              tone="attention"
              title={
                staleNodes.length === 1
                  ? t("Un elemento puede estar anticuado")
                  : t`${staleNodes.length} elementos pueden estar anticuados`
              }
              role="status"
            >
              <p>
                {t(
                  "Tienen cambios pendientes de revisar o de incorporar. En la lista aparecen señalados.",
                )}
              </p>
            </Notice>
          ) : null}
          {graph.nodes.length &&
          (graph.edges.length ||
            graph.asOf ||
            graph.nodes.some((node) => node.nodeSource !== "KNOWLEDGE")) ? (
            <GraphExplorer graph={graph} />
          ) : graph.nodes.length ? (
            <div className="relations-start">
              <RelationPreview
                titles={graph.nodes.map(
                  (node) => node.title ?? node.path ?? "",
                )}
              />
              <section className="start" aria-labelledby="graph-start">
                <Scene name="bridges" />
                <h2 id="graph-start">{t("Cómo aparecen las relaciones")}</h2>
                <ul>
                  <li>
                    <Icon name="draft" />
                    <div>
                      <strong>{t("Un documento enlaza con otro")}</strong>
                      <Link href="/author">
                        {t("Escribir uno que cite a otro")}
                      </Link>
                    </div>
                  </li>
                  <li>
                    <Icon name="model" />
                    <div>
                      <strong>{t("Un modelo las lee en los textos")}</strong>
                      <Link href="/admin/models">
                        {t("Elegir el extractor")}
                      </Link>
                    </div>
                  </li>
                  <li>
                    <Icon name="connector" />
                    <div>
                      <strong>
                        {t("Llegan de tu código y tus herramientas")}
                      </strong>
                      <Link href="/admin/connectors">
                        {t("Ver los conectores")}
                      </Link>
                    </div>
                  </li>
                </ul>
              </section>
            </div>
          ) : (
            <Empty
              action={
                <Link
                  className="button"
                  href={`/ingest?vaultId=${encodeURIComponent(selected.id)}`}
                >
                  {t("Añadir fuentes")}
                </Link>
              }
            >
              {t("Esta base todavía no tiene documentos aprobados.")}
            </Empty>
          )}
          <TechDetails
            summary={t("Datos completos")}
            items={[
              [t("Base"), selected.id],
              [t("Fecha consultada"), graph.asOf],
              [
                t("Elementos por dominio"),
                graph.byLayer
                  .map((entry) => `${entry.graph_domain}: ${entry.nodes}`)
                  .join(", "),
              ],
              [
                t("Relaciones por tipo"),
                graph.byRelationType
                  .map((entry) => `${entry.relation_type}: ${entry.edges}`)
                  .join(", "),
              ],
            ]}
          >
            <RawData
              name={t("Relaciones")}
              file="relaciones.json"
              value={JSON.stringify(graph, null, 2)}
            />
          </TechDetails>
        </>
      ) : null}
    </main>
  );
}

const count = (value: number, one: string, many: string) =>
  `${value} ${value === 1 ? one : many}`;

/**
 * What is on screen and as of when. Only relations between code and systems
 * keep their history: the API returns everything else as it is today.
 */
function scopeSentence(graph: OperatorGraph, base: string): string {
  const documents = graph.nodes.filter(
    (node) => node.nodeSource === "KNOWLEDGE",
  ).length;
  const others = graph.byLayer
    .filter((entry) => entry.graph_domain !== "EPISTEMIC")
    .map(
      (entry) =>
        t`${count(entry.nodes, t("elemento"), t("elementos"))} de ${domainLabel(entry.graph_domain).toLowerCase()}`,
    );
  const parts = [
    ...(documents ? [count(documents, t("documento"), t("documentos"))] : []),
    ...others,
    ...(graph.edges.length
      ? [count(graph.edges.length, t("relación"), t("relaciones"))]
      : []),
  ];
  const listed =
    parts.length > 1
      ? t`${parts.slice(0, -1).join(", ")} y ${parts.at(-1)}`
      : (parts[0] ?? t("ningún elemento"));
  const alone = !graph.edges.length
    ? graph.asOf
      ? t(" En esa fecha no había relaciones registradas.")
      : t(" Todavía no hay relaciones registradas.")
    : graph.orphanDocuments
      ? t` ${count(graph.orphanDocuments, t("elemento no tiene"), t("elementos no tienen"))} ninguna relación.`
      : "";
  const when = graph.asOf
    ? t` Las relaciones entre código y sistemas son las que valían el ${dateTimeLabel(graph.asOf)}. Las relaciones entre documentos y los datos de cada elemento son los de ahora.`
    : t(" Es lo que hay ahora mismo.");
  return t`${base} tiene ${listed}.${alone}${when}`;
}
