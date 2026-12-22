import Link from "next/link";
import { akp, akpOptional } from "../../../lib/api";
import { codeLabel, dateTimeLabel } from "../../../lib/labels";
import { Empty, PageHeader, Section, TechDetails } from "../../components/ui";
import { NO_BASES } from "../base-switcher";
import { Facts } from "../facts";
import { ItemRow } from "../item-row";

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
        title="Espacios"
        description="Un espacio reúne a un grupo de personas y las bases de conocimiento que comparten. Aquí se consultan; los accesos se cambian en Equipo."
      />
      {spaceIds.length ? null : <Empty>{NO_BASES}</Empty>}
      {spaceIds.map((id) => {
        const space = named.find((entry) => entry.id === id);
        const vaults = response.vaults.filter((vault) => vault.space_id === id);
        return (
          <Section
            key={id}
            id={`space-${id}`}
            title={space?.name ?? `Espacio ${id.slice(0, 8)}`}
            description={
              space
                ? `Visibilidad: ${codeLabel(space.visibility).toLowerCase()}.`
                : "Tu cuenta no administra este espacio, así que no puede ver su nombre."
            }
          >
            {vaults.length ? (
              <table className="data">
                <thead>
                  <tr>
                    <th>Base de conocimiento</th>
                    <th>Visibilidad</th>
                    <th>Última importación</th>
                    <th className="is-number">Con acceso propio</th>
                    <th>
                      <span className="visually-hidden">Acciones</span>
                    </th>
                  </tr>
                </thead>
                {vaults.map((vault) => (
                  <ItemRow
                    key={vault.id}
                    name={vault.name}
                    toggle="Detalle"
                    columns={5}
                    cells={
                      <>
                        <td className="item-name">
                          <strong>
                            <Link href={`/knowledge-bases/${vault.id}`}>
                              {vault.name}
                            </Link>
                          </strong>
                          {vault.enabled === false ? (
                            <small>Desactivada</small>
                          ) : null}
                        </td>
                        <td data-label="Visibilidad">
                          {codeLabel(vault.visibility)}
                        </td>
                        <td data-label="Importada">
                          {vault.last_imported_at
                            ? dateTimeLabel(vault.last_imported_at)
                            : "No consta"}
                        </td>
                        <td data-label="Personas" className="is-number">
                          {team?.vaultMemberships
                            ? people(vault.id)
                            : "Sin permiso"}
                        </td>
                      </>
                    }
                    action={
                      <Link
                        className="button"
                        href={`/admin/team?vaultId=${vault.id}`}
                      >
                        Ver personas
                        <span className="visually-hidden">
                          {" "}
                          de {vault.name}
                        </span>
                      </Link>
                    }
                  >
                    <Facts
                      items={[
                        ["Clave", vault.vault_key],
                        ["Identificador", vault.id],
                        ["Rama", vault.default_branch],
                        ["Versión publicada", vault.current_revision],
                        ["Espacio", id],
                        ["Nombre corto del espacio", space?.slug],
                      ]}
                    />
                  </ItemRow>
                ))}
              </table>
            ) : (
              <Empty>Este espacio no tiene bases que puedas ver.</Empty>
            )}
          </Section>
        );
      })}
      <footer className="page-reference">
        <TechDetails summary="Datos completos de las bases (JSON)">
          <pre>{JSON.stringify(response, null, 2)}</pre>
        </TechDetails>
        {spaceIds.length ? (
          <TechDetails
            summary="Identificadores de los espacios"
            items={spaceIds.map((id): [string, string] => [
              named.find((entry) => entry.id === id)?.name ?? "Sin nombre",
              id,
            ])}
          />
        ) : null}
      </footer>
    </main>
  );
}
