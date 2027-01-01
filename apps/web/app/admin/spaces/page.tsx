import { NoBase } from "../../components/no-base";
import { t } from "../../../lib/i18n";
import { Icon } from "../../components/icons";
import { RawData } from "../../components/raw-data";
import Link from "next/link";
import { akp, akpOptional } from "../../../lib/api";
import { quantity } from "../../../lib/work-labels";
import { roleLabel } from "../../../lib/labels";
import { Empty, Notice, PageHeader, TechDetails } from "../../components/ui";
import { BaseForm } from "../../components/base-form";
import type { BaseCover } from "../../../lib/reading-room";
import { ConfirmSubmit } from "../../components/confirm-submit";
import { Drawer } from "../../components/drawer";
import { Field } from "../../components/field";
import {
  ORGANIZATION_ROLE,
  organizationResult,
  type Organization,
} from "../../../lib/organizations";
import {
  archiveBase,
  changeOrganizationMember,
  createBase,
  createOrganization,
  createSpace,
  renameOrganization,
  renameSpace,
} from "./actions";
import { PasswordLinkButton } from "./password-link";

type Vault = {
  id: string;
  space_id: string;
  vault_key: string;
  name: string;
  visibility: string;
  cover?: BaseCover | null;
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
              className="button button-primary"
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
      {mine.organizations.length ? null : <NoBase scene="gate" />}
      {mine.organizations.map((organization) => (
        <section
          key={organization.id}
          className="section organization"
          aria-labelledby={organization.id}
        >
          <div className="section-head">
            <h2 id={organization.id}>
              {organization.name}{" "}
              <span className="count">
                {ORGANIZATION_ROLE[organization.role]}
              </span>
            </h2>
            {organization.role === "MEMBER" ? null : (
              <span className="actions">
                <Drawer
                  label={t("Nuevo espacio")}
                  icon="add"
                  className="button"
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
                  className="button button-quiet"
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
          <div className="box tree">
            {organization.spaces.length ? null : (
              <p className="tree-none">
                {t("Todavía no tiene ningún espacio.")}
              </p>
            )}
            {organization.spaces.map((space) => {
              const id = space.id;
              const vaults = response.vaults.filter(
                (vault) => vault.space_id === id,
              );
              const administered = space.roles.includes("ADMIN");
              return (
                <section key={id} aria-labelledby={`space-${id}`}>
                  <div className="tree-head">
                    <Icon name="space" />
                    <h3 id={`space-${id}`}>{space.name}</h3>
                    <p className="muted">
                      {space.roles.length
                        ? space.roles.map(roleLabel).join(", ")
                        : t("No estás en él")}
                    </p>
                    {administered ? (
                      <span className="actions">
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
                        <Drawer
                          label={t("Cambiar el nombre")}
                          title={t`Cambiar ${space.name}`}
                          icon="draft"
                          className="button button-quiet"
                        >
                          <form action={renameSpace} className="work-form">
                            <input type="hidden" name="spaceId" value={id} />
                            <Field label={t("Nombre")}>
                              <input
                                name="name"
                                required
                                maxLength={200}
                                defaultValue={space.name}
                              />
                            </Field>
                            <button type="submit" className="button-primary">
                              {t("Guardar")}
                            </button>
                          </form>
                        </Drawer>
                      </span>
                    ) : null}
                  </div>
                  {vaults.length ? (
                    <ul className="tree-bases">
                      {vaults.map((vault) => (
                        <li key={vault.id}>
                          <div>
                            <Link
                              className="cell-title"
                              href={`/knowledge-bases/${vault.id}`}
                            >
                              {vault.name}
                            </Link>
                            <p className="muted">
                              {[
                                team?.vaultMemberships
                                  ? quantity(
                                      people(vault.id),
                                      t("persona"),
                                      t("personas"),
                                    )
                                  : null,
                                vault.visibility === "PRIVATE"
                                  ? t("solo quien se añada")
                                  : null,
                              ]
                                .filter(Boolean)
                                .join(", ")}
                            </p>
                          </div>
                          <nav aria-label={t`Administrar ${vault.name}`}>
                            <Link href={`/admin/team?vaultId=${vault.id}`}>
                              {t("Personas")}
                            </Link>
                            <Link
                              href={`/admin/team-policies?vaultId=${vault.id}`}
                            >
                              {t("Políticas")}
                            </Link>
                            <Link
                              href={`/knowledge-bases/${vault.id}?tab=settings`}
                            >
                              {t("Configuración")}
                            </Link>
                            <Link href={`/admin/profiles?vaultId=${vault.id}`}>
                              {t("Perfil")}
                            </Link>
                            {administered ? (
                              <BaseForm base={vault} from="organization" />
                            ) : null}
                            {administered ? (
                              <form action={archiveBase}>
                                <input
                                  type="hidden"
                                  name="vaultId"
                                  value={vault.id}
                                />
                                <input
                                  type="hidden"
                                  name="archived"
                                  value="true"
                                />
                                <ConfirmSubmit
                                  label={t("Archivar")}
                                  question={t`¿Archivar «${vault.name}»? Nadie la verá ni la encontrará hasta que la recuperes. No se borra nada.`}
                                  confirmLabel={t("Sí, archivar")}
                                />
                              </form>
                            ) : null}
                          </nav>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="tree-none">
                      {administered
                        ? t("Todavía no tiene ninguna base. Crea la primera.")
                        : t("Este espacio no tiene bases que puedas ver.")}
                    </p>
                  )}
                  {space.archived?.length ? (
                    <Drawer
                      label={t`Archivadas (${space.archived.length})`}
                      title={t`Bases archivadas de ${space.name}`}
                    >
                      <ul className="tree-bases">
                        {space.archived.map((base) => (
                          <li key={base.id}>
                            <span>{base.name}</span>
                            <form action={archiveBase}>
                              <input
                                type="hidden"
                                name="vaultId"
                                value={base.id}
                              />
                              <input
                                type="hidden"
                                name="archived"
                                value="false"
                              />
                              <button type="submit">{t("Recuperar")}</button>
                            </form>
                          </li>
                        ))}
                      </ul>
                    </Drawer>
                  ) : null}
                </section>
              );
            })}
          </div>
          {members.get(organization.id)?.length ? (
            <details className="tech">
              <summary>
                {t`Personas de ${organization.name} (${members.get(organization.id)!.length})`}
              </summary>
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
                            className="button button-quiet"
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
                            {member.role === "OWNER" ? null : (
                              <PasswordLinkButton
                                organizationId={organization.id}
                                userId={member.userId}
                              />
                            )}
                          </Drawer>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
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
            ...response.vaults
              .filter((vault) =>
                organization.spaces.some(({ id }) => id === vault.space_id),
              )
              .flatMap((vault): Array<[string, string]> => [
                [vault.name, vault.id],
                [t`${vault.name}, clave`, vault.vault_key],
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
