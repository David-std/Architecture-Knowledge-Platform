import Link from "next/link";
import { akp, akpOptional } from "../../../lib/api";
import { codeLabel, dateTimeLabel } from "../../../lib/labels";
import {
  Empty,
  PageHeader,
  Row,
  Rows,
  Section,
  Status,
  TechDetails,
} from "../../components/ui";
import { NO_BASES } from "../base-switcher";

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
    akpOptional<{ spaces: Space[] }>("/v1/operator/team"),
  ]);
  const named = team?.spaces ?? [];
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
        actions={
          <Link className="button" href="/admin/team">
            Ver personas y accesos
          </Link>
        }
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
              <Rows>
                {vaults.map((vault) => (
                  <Row
                    key={vault.id}
                    title={
                      <Link href={`/knowledge-bases/${vault.id}`}>
                        {vault.name}
                      </Link>
                    }
                    status={
                      vault.enabled === false ? (
                        <Status tone="quiet">Desactivada</Status>
                      ) : null
                    }
                    meta={[
                      `Visibilidad: ${codeLabel(vault.visibility).toLowerCase()}`,
                      vault.last_imported_at
                        ? `Última importación el ${dateTimeLabel(vault.last_imported_at)}`
                        : null,
                    ]}
                    detail={
                      <TechDetails
                        items={[
                          ["Clave", vault.vault_key],
                          ["Identificador", vault.id],
                          ["Rama", vault.default_branch],
                          ["Versión publicada", vault.current_revision],
                        ]}
                      />
                    }
                    action={
                      <Link
                        className="button"
                        href={`/admin/team?vaultId=${vault.id}`}
                        aria-label={`Ver quién tiene acceso a ${vault.name}`}
                      >
                        Quién tiene acceso
                      </Link>
                    }
                  />
                ))}
              </Rows>
            ) : (
              <Empty>Este espacio no tiene bases que puedas ver.</Empty>
            )}
            <TechDetails
              summary="Identificadores del espacio"
              items={[
                ["Identificador", id],
                ["Nombre corto", space?.slug],
              ]}
            />
          </Section>
        );
      })}
      {response.vaults.length ? (
        <Section
          id="spaces-tech"
          title="Datos completos"
          description="Para diagnóstico."
        >
          <TechDetails summary="Todas las bases (JSON)">
            <pre>{JSON.stringify(response, null, 2)}</pre>
          </TechDetails>
        </Section>
      ) : null}
    </main>
  );
}
