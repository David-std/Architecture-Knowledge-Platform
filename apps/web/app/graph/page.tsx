import { t } from "../../lib/i18n";
import { Icon } from "../components/icons";
import { DateField } from "../components/date-field";
import Link from "next/link";
import { ArtworkCover, Scene } from "../components/artwork-cover";
import { RelationPreview } from "./relation-preview";
import { akpOptional, akpVaults } from "../../lib/api";
import { selectVault, type VaultOption } from "../../lib/vault-scope";
import { Empty, Notice, PageHeader } from "../components/ui";
import { BaseSelect } from "../components/base-select";
import { GraphExplorer } from "./graph-explorer";

export default async function GraphPage({
  searchParams,
}: {
  searchParams: Promise<{ vaultId?: string; asOf?: string }>;
}) {
  const params = await searchParams;
  const registry = await akpVaults<VaultOption>();
  const selection = selectVault(
    registry.vaults ?? [],
    params.vaultId ?? registry.chosen,
  );
  const selected = selection.vault;
  const asOf = params.asOf?.trim() ?? "";
  const invalidDate = Boolean(asOf) && Number.isNaN(Date.parse(asOf));
  const counted =
    (
      await akpOptional<{
        vaults: Array<{
          vaultId: string;
          documents: number;
          elements: number;
          relations: number;
        }>;
      }>("/v1/operator/graph/counts")
    )?.vaults ?? [];
  const figures = selected
    ? counted.find(({ vaultId }) => vaultId === selected.id)
    : undefined;
  // Nothing joins them yet: what there is, and how relations appear.
  const titles =
    selected && figures?.documents && !figures.relations
      ? ((
          await akpOptional<{ documents: Array<{ title: string }> }>(
            `/v1/vaults/${encodeURIComponent(selected.id)}/documents?limit=5`,
          )
        )?.documents.map(({ title }) => title) ?? [])
      : [];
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
          <BaseSelect
            key={selected?.id ?? "none"}
            id="graph-base"
            page="/graph"
            vaults={vaults}
            chosen={selected?.id ?? ""}
          />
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
          <ul className="base-cards is-choice">
            {vaults.map((vault) => {
              const held = counted.find(({ vaultId }) => vaultId === vault.id);
              return (
                <li key={vault.id}>
                  <ArtworkCover
                    base={vault.id}
                    cover={vault.cover}
                    className="base-hero-cover"
                  />
                  <div>
                    <h2>{vault.name}</h2>
                    <dl className="figures">
                      <div>
                        <dt>{t("Documentos")}</dt>
                        <dd>{held?.documents ?? "—"}</dd>
                      </div>
                      <div>
                        <dt>{t("Relaciones")}</dt>
                        <dd>
                          {held?.relations.toLocaleString("es-ES") ?? "—"}
                        </dd>
                      </div>
                    </dl>
                    <Link
                      className="button"
                      href={`/graph?vaultId=${encodeURIComponent(vault.id)}`}
                      aria-label={t`Ver relaciones: ${vault.name}`}
                    >
                      {t("Ver relaciones")}
                    </Link>
                  </div>
                </li>
              );
            })}
          </ul>
        )
      ) : null}

      {selected && !invalidDate ? (
        figures?.relations ? (
          <GraphExplorer
            key={`${selected.id} ${asOf}`}
            vaultId={selected.id}
            asOf={asOf || null}
          />
        ) : figures?.documents ? (
          <div className="relations-start">
            <RelationPreview titles={titles} />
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
                    <Link href="/admin/models">{t("Elegir el extractor")}</Link>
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
        )
      ) : null}
    </main>
  );
}
