import { t } from "../../../lib/i18n";
import { Icon } from "../../components/icons";
import { RawData } from "../../components/raw-data";
import Link from "next/link";
import { akp, akpOptional } from "../../../lib/api";
import { codeLabel, roleLabel, timeAgo } from "../../../lib/labels";
import {
  Empty,
  Notice,
  PageHeader,
  Section,
  Status,
  TechDetails,
} from "../../components/ui";
import { NO_BASES } from "../base-switcher";
import { ConfirmSubmit } from "../../components/confirm-submit";
import { Drawer } from "../../components/drawer";
import { Field } from "../../components/field";
import {
  ORGANIZATION_ROLE,
  organizationResult,
  type Organization,
} from "../../../lib/organizations";
import {
  changeOrganizationMember,
  createBase,
  createOrganization,
  createSpace,
  renameOrganization,
} from "./actions";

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

type Member = {
  userId: string;
  email: string;
  displayName: string;
  role: string;
  spaces: Array<{ name: string }>;
};

const VisibilityField = () => (
  <Field
    label={t("Quién lo ve")}
    help={t(
      "Privado: solo las personas que añadas una a una. Equipo: quien esté en el espacio, según su rol.",
    )}
  >
    <select name="visibility" defaultValue="TEAM">
      <option value="TEAM">{t("El equipo")}</option>
      <option value="PRIVATE">{t("Solo quien yo añada")}</option>
    </select>
  </Field>
);

export default async function SpacesPage({
  searchParams,
}: {
  searchParams: Promise<{ result?: string }>;
}) {
  const query = await searchParams;
  const [vaultList, team, mine] = await Promise.all([
    akpOptional<{ vaults: Vault[] }>("/v1/vaults"),
    akpOptional<{
      spaces: Space[];
      vaultMemberships?: Array<{ vault_id: string; enabled: boolean }>;
    }>("/v1/operator/team"),
    akp<{ organizations: Organization[]; mayCreate: boolean }>(
      "/v1/organizations",
    ),
  ]);
  const response = vaultList ?? { vaults: [] };
  const people = (vaultId: string) =>
    (team?.vaultMemberships ?? []).filter(
      (member) => member.vault_id === vaultId && member.enabled,
    ).length;
  const members = new Map(
    await Promise.all(
      mine.organizations
        .filter(({ role }) => role !== "MEMBER")
        .map(
          async ({ id }) =>
            [
              id,
              (
                await akpOptional<{ members: Member[] }>(
                  `/v1/organizations/${id}/members`,
                )
              )?.members ?? [],
            ] as const,
        ),
    ),
  );
  const { actor } = await akp<{ actor: { id: string } | null }>(
    "/v1/auth/session",
  );
  const result = organizationResult(query.result);

  return (
    <main className="admin-page">
      <PageHeader
        title={t("Organización")}
        help={t(
          "Una organización reúne espacios, y cada espacio, a un grupo de personas con las bases que comparten. Administrar la organización no da acceso a leer sus espacios: para eso hay que estar en ellos.",
        )}
        actions={
          mine.mayCreate ? (
            <Drawer
              label={t("Nueva organización")}
              icon="add"
              className="button"
            >
              <form action={createOrganization} className="work-form">
                <Field
                  label={t("Nombre")}
                  help={t("El de tu equipo, tu empresa o tu universidad.")}
                >
                  <input name="name" required maxLength={200} />
                </Field>
                <button type="submit" className="button-primary">
                  {t("Crear organización")}
                </button>
              </form>
            </Drawer>
          ) : null
        }
      />
      {result ? (
        <Notice
          tone={result.tone}
          role={result.tone === "ok" ? "status" : "alert"}
        >
          <p>{result.text}</p>
        </Notice>
      ) : null}
      {mine.organizations.length ? null : <Empty>{NO_BASES()}</Empty>}
      {mine.organizations.map((organization) => (
        <section
          key={organization.id}
          className="organization"
          aria-labelledby={organization.id}
        >
          <div className="lead-card">
            <div>
              <Status tone="quiet">
                {ORGANIZATION_ROLE[organization.role]}
              </Status>
              <h2 id={organization.id}>{organization.name}</h2>
              {organization.role === "MEMBER" ? null : (
                <span className="actions">
                  <Drawer
                    label={t("Nuevo espacio")}
                    icon="add"
                    className="button button-primary"
                  >
                    <form action={createSpace} className="work-form">
                      <input
                        type="hidden"
                        name="organizationId"
                        value={organization.id}
                      />
                      <Field
                        label={t("Nombre")}
                        help={t("Un curso, un proyecto o un área.")}
                      >
                        <input name="name" required maxLength={200} />
                      </Field>
                      <VisibilityField />
                      <button type="submit" className="button-primary">
                        {t("Crear espacio")}
                      </button>
                    </form>
                  </Drawer>
                  <Drawer
                    label={t("Cambiar el nombre")}
                    icon="draft"
                    className="button"
                  >
                    <form action={renameOrganization} className="work-form">
                      <input
                        type="hidden"
                        name="organizationId"
                        value={organization.id}
                      />
                      <Field label={t("Nombre")}>
                        <input
                          name="name"
                          required
                          maxLength={200}
                          defaultValue={organization.name}
                        />
                      </Field>
                      <button type="submit" className="button-primary">
                        {t("Guardar")}
                      </button>
                    </form>
                  </Drawer>
                </span>
              )}
            </div>
            <dl className="figures">
              <div>
                <dt>{t("Personas")}</dt>
                <dd>{organization.members}</dd>
              </div>
              <div>
                <dt>{t("Espacios")}</dt>
                <dd>{organization.spaces.length}</dd>
              </div>
            </dl>
          </div>
          {organization.spaces.map((space) => {
            const id = space.id;
            const vaults = response.vaults.filter(
              (vault) => vault.space_id === id,
            );
            const administered = space.roles.includes("ADMIN");
            return (
              <Section
                key={id}
                id={`space-${id}`}
                title={
                  <>
                    {space.name}
                    <span className="visually-hidden">
                      , {organization.name}
                    </span>
                  </>
                }
                description={
                  space.roles.length
                    ? t`Visibilidad: ${codeLabel(space.visibility).toLowerCase()}. Tu rol: ${space.roles.map(roleLabel).join(", ")}.`
                    : t(
                        "No estás en este espacio, así que no puedes ver lo que contiene.",
                      )
                }
                action={
                  administered ? (
                    <span className="actions">
                      <Link className="button" href="/admin/team">
                        {t("Personas")}
                      </Link>
                      <Drawer
                        label={t("Nueva base")}
                        icon="add"
                        className="button"
                      >
                        <form action={createBase} className="work-form">
                          <input type="hidden" name="spaceId" value={id} />
                          <Field
                            label={t("Nombre")}
                            help={t(
                              "Lo que reúne: los apuntes de un curso, las decisiones de un proyecto…",
                            )}
                          >
                            <input name="name" required maxLength={200} />
                          </Field>
                          <VisibilityField />
                          <button type="submit" className="button-primary">
                            {t("Crear base")}
                          </button>
                        </form>
                      </Drawer>
                    </span>
                  ) : null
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
                          <Status
                            tone={vault.enabled === false ? "quiet" : "ok"}
                          >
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
                          <Link
                            href={`/admin/team-policies?vaultId=${vault.id}`}
                          >
                            <Icon name="policy" size={16} />
                            {t("Políticas")}
                          </Link>
                          <Link
                            href={`/knowledge-bases/${vault.id}?tab=settings`}
                          >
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
                  <Empty>
                    {administered
                      ? t("Todavía no tiene ninguna base. Crea la primera.")
                      : t("Este espacio no tiene bases que puedas ver.")}
                  </Empty>
                )}
              </Section>
            );
          })}
          {members.get(organization.id)?.length ? (
            <Section
              id={`people-${organization.id}`}
              title={t`Personas de ${organization.name}`}
            >
              <table className="stack-table">
                <thead>
                  <tr>
                    <th>{t("Persona")}</th>
                    <th>{t("Espacios")}</th>
                    <th>{t("En la organización")}</th>
                    <th>
                      <span className="visually-hidden">{t("Acciones")}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {members.get(organization.id)!.map((member) => (
                    <tr key={member.userId}>
                      <td data-label={t("Persona")}>
                        <strong>{member.displayName}</strong>
                        <span className="cell-support">{member.email}</span>
                      </td>
                      <td data-label={t("Espacios")}>
                        {member.spaces.map(({ name }) => name).join(", ") ||
                          "—"}
                      </td>
                      <td data-label={t("En la organización")}>
                        {ORGANIZATION_ROLE[member.role]}
                      </td>
                      <td className="is-action">
                        {member.userId === actor?.id ? (
                          <span className="muted">{t("Eres tú")}</span>
                        ) : organization.role === "OWNER" ? (
                          <Drawer
                            label={t("Cambiar")}
                            title={member.displayName}
                            icon="settings"
                            className="button"
                          >
                            <form
                              action={changeOrganizationMember}
                              className="work-form"
                            >
                              <input
                                type="hidden"
                                name="organizationId"
                                value={organization.id}
                              />
                              <input
                                type="hidden"
                                name="userId"
                                value={member.userId}
                              />
                              <Field
                                label={t("Rol en la organización")}
                                help={t(
                                  "Propietario: decide quién la dirige. Administración: crea espacios. Miembro: solo entra en los espacios donde está.",
                                )}
                              >
                                <select name="role" defaultValue={member.role}>
                                  {["MEMBER", "ADMIN", "OWNER"].map((role) => (
                                    <option key={role} value={role}>
                                      {ORGANIZATION_ROLE[role]}
                                    </option>
                                  ))}
                                </select>
                              </Field>
                              <button type="submit" className="button-primary">
                                {t("Guardar")}
                              </button>
                              <ConfirmSubmit
                                label={t("Quitar de la organización")}
                                question={t`¿Quitar a ${member.displayName}? Pierde el acceso a todos los espacios y sus agentes quedan revocados.`}
                                confirmLabel={t("Sí, quitar")}
                                name="action"
                                value="remove"
                              />
                            </form>
                          </Drawer>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Section>
          ) : null}
        </section>
      ))}
      <footer className="page-reference">
        <TechDetails
          items={mine.organizations.flatMap((organization) => [
            [organization.name, organization.id] as [string, string],
            ...organization.spaces.map((space): [string, string] => [
              space.name,
              space.id,
            ]),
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
