import { t } from "../../../lib/i18n";
import { Icon } from "../../components/icons";
import { RawData } from "../../components/raw-data";
import Link from "next/link";
import { akp, akpOptional } from "../../../lib/api";
import { codeLabel, timeAgo } from "../../../lib/labels";
import {
  Empty,
  PageHeader,
  Section,
  Status,
  TechDetails,
} from "../../components/ui";
import { NO_BASES } from "../base-switcher";
import { Facts } from "../../components/ui";

type Vault = {
  id: string;
  space_id: string;
  vault_key: string;
  name: string;
  visibility: string;
  default_branch?: string | null;
  enabled?: boolean;
  current_revision?: string | null;
  last_imported_at?: string | null;
};

type Space = { id: string; slug: string; name: string; visibility: string };

export default async function SpacesPage() {
  const [response, team] = await Promise.all([
    akp<{ vaults: Vault[] }>("/v1/vaults"),
    akpOptional<{
      spaces: Space[];
      vaultMemberships?: Array<{ vault_id: string; enabled: boolean }>;
    }>("/v1/operator/team"),
  ]);
  const named = team?.spaces ?? [];
  const people = (vaultId: string) =>
    (team?.vaultMemberships ?? []).filter(
      (member) => member.vault_id === vaultId && member.enabled,
    ).length;
  const spaceIds = [
    ...new Set([
      ...named.map((space) => space.id),
      ...response.vaults.map((vault) => vault.space_id),
    ]),
  ];

  return (
    <main className="admin-page">
      <PageHeader
        title={t("Espacios")}
        help={t(
          "Un espacio reúne a un grupo de personas y las bases de conocimiento que comparten. Aquí se consultan; los accesos se cambian en Equipo.",
        )}
      />
      {spaceIds.length ? null : <Empty>{NO_BASES()}</Empty>}
      {spaceIds.map((id) => {
        const space = named.find((entry) => entry.id === id);
        const vaults = response.vaults.filter((vault) => vault.space_id === id);
        return (
          <Section
            key={id}
            id={`space-${id}`}
            title={space?.name ?? t`Espacio ${id.slice(0, 8)}`}
            description={
              space
                ? t`Visibilidad: ${codeLabel(space.visibility).toLowerCase()}.`
                : t(
                    "Tu cuenta no administra este espacio, así que no puede ver su nombre.",
                  )
            }
          >
            {vaults.length ? (
              <ul className="base-cards">
                {vaults.map((vault) => (
                  <li key={vault.id}>
                    <div className="base-card-head">
                      <h3>
                        <Link href={`/knowledge-bases/${vault.id}`}>
                          {vault.name}
                        </Link>
                      </h3>
                      <Status tone={vault.enabled === false ? "quiet" : "ok"}>
                        {vault.enabled === false
                          ? t("Desactivada")
                          : t("Activa")}
                      </Status>
                    </div>
                    <dl className="figures">
                      <div>
                        <dt>{t("Personas")}</dt>
                        <dd>
                          {team?.vaultMemberships ? people(vault.id) : "—"}
                        </dd>
                      </div>
                      <div>
                        <dt>{t("Quién la ve")}</dt>
                        <dd>{codeLabel(vault.visibility)}</dd>
                      </div>
                      {vault.last_imported_at ? (
                        <div>
                          <dt>{t("Importada")}</dt>
                          <dd>{timeAgo(vault.last_imported_at)}</dd>
                        </div>
                      ) : null}
                    </dl>
                    <nav aria-label={t`Administrar ${vault.name}`}>
                      <Link href={`/admin/team?vaultId=${vault.id}`}>
                        <Icon name="people" size={16} />
                        {t("Personas")}
                      </Link>
                      <Link href={`/admin/team-policies?vaultId=${vault.id}`}>
                        <Icon name="policy" size={16} />
                        {t("Políticas")}
                      </Link>
                      <Link href={`/knowledge-bases/${vault.id}?tab=settings`}>
                        <Icon name="settings" size={16} />
                        {t("Configuración")}
                      </Link>
                      <Link href={`/admin/profiles?vaultId=${vault.id}`}>
                        <Icon name="profile" size={16} />
                        {t("Perfil")}
                      </Link>
                    </nav>
                    <TechDetails
                      items={[
                        [t("Clave"), vault.vault_key],
                        [t("Identificador"), vault.id],
                        [t("Rama"), vault.default_branch],
                        [t("Versión publicada"), vault.current_revision],
                        [t("Espacio"), id],
                        [t("Nombre corto del espacio"), space?.slug],
                      ]}
                    />
                  </li>
                ))}
              </ul>
            ) : (
              <Empty>{t("Este espacio no tiene bases que puedas ver.")}</Empty>
            )}
          </Section>
        );
      })}
      <footer className="page-reference">
        <TechDetails
          items={spaceIds.map((id): [string, string] => [
            named.find((entry) => entry.id === id)?.name ?? t("Sin nombre"),
            id,
          ])}
        >
          <RawData
            name={t("Datos de las bases")}
            file="bases.json"
            value={JSON.stringify(response, null, 2)}
          />
        </TechDetails>
      </footer>
    </main>
  );
}
