import { NoAccess } from "../../components/if-may";
import { Drawer } from "../../components/drawer";
import {
  organizationResult,
  type Organization,
} from "../../../lib/organizations";
import { revokeInvitation } from "./invite-actions";
import { InviteForm } from "./invite-form";
import { localized, t } from "../../../lib/i18n";
import { Field } from "../../components/field";
import { randomUUID } from "node:crypto";
import { Icon } from "../../components/icons";
import Link from "next/link";
import { revalidatePath } from "next/cache";
import { akp, akpOptional, chosenBase } from "../../../lib/api";
import { agentsByOwner, latestOfEach } from "../../../lib/agent-owners";
import {
  codeLabel,
  dateTimeLabel,
  relativeTime,
  timeAgo,
  roleLabel,
} from "../../../lib/labels";
import {
  ABILITIES,
  ROLE_EFFECT,
  VAULT_ROLES,
  abilities,
  briefAbilities,
  briefActions,
} from "../../../lib/roles";
import { ConfirmSubmit } from "../../components/confirm-submit";
import {
  Empty,
  Notice,
  PageHeader,
  Section,
  Status,
  TechDetails,
} from "../../components/ui";
import { AGENT_ACTION_LABELS } from "../../agents/agent-types";
import { BaseSwitcher } from "../base-switcher";
import { Facts } from "../../components/ui";
import { ItemRow } from "../item-row";

type Scope = {
  spaceId: string;
  pathPrefix: string | null;
  permissions: string[];
};

type TeamResponse = {
  generatedAt: string;
  scope: { spaces: string[]; vaultIds: string[] };
  spaces: Array<{
    id: string;
    organization_id: string;
    slug: string;
    name: string;
    visibility: string;
    created_at: string;
  }>;
  vaults: Array<{
    id: string;
    space_id: string;
    vault_key: string;
    name: string;
    visibility: string;
    enabled: boolean;
    current_revision: string | null;
  }>;
  memberships: Array<{
    id: string;
    user_id: string;
    space_id: string;
    role: string;
    path_prefix: string | null;
    email: string;
    display_name: string;
  }>;
  vaultMemberships: Array<{
    id: string;
    user_id: string;
    vault_id: string;
    role: string;
    path_prefix: string | null;
    permissions: string[];
    enabled: boolean;
    email: string;
    display_name: string;
  }>;
  principals: Array<{
    id: string;
    kind: string;
    user_id: string | null;
    parent_principal_id: string | null;
    session_id: string | null;
    vault_id: string | null;
    display_name: string;
    allowed_actions: string[];
    policy_revision: number;
    state: string;
    created_at: string;
    revoked_at: string | null;
  }>;
  apiCredentials: Array<{
    id: string;
    kind: "API_TOKEN";
    userId: string;
    email: string;
    displayName: string;
    label: string;
    scopes: Scope[];
    expiresAt: string | null;
    revokedAt: string | null;
    createdAt: string;
    revocable: boolean;
    crossScope: boolean;
  }>;
  principalCredentials: Array<{
    id: string;
    kind: "PRINCIPAL_CREDENTIAL";
    principalId: string;
    principalKind: string;
    principalName: string;
    principalState: string;
    ownerUserId: string | null;
    ownerEmail: string | null;
    ownerDisplayName: string | null;
    vaultId: string;
    sessionId: string | null;
    label: string;
    scopes: Scope[];
    allowedActions: string[];
    policyRevision: number;
    expiresAt: string;
    revokedAt: string | null;
    createdAt: string;
    revocable: boolean;
    crossScope: boolean;
  }>;
};

type WorkspaceHome = {
  activeSessions: Array<{
    id: string;
    vault_id: string;
    purpose: string;
    revision_set_hash: string | null;
    pinned_at: string | null;
    updated_at: string;
  }>;
};

type FederationResponse = {
  peers: Array<{
    id: string;
    spaceId: string | null;
    peerKey: string;
    displayName: string;
    discoveryMode: string;
    trustState: string;
    revision: string | null;
    lastSeenAt: string | null;
    compatibility: unknown;
  }>;
  boundary: string;
};

type Invitation = {
  id: string;
  spaceName: string;
  email: string;
  role: string;
  bases: Array<{ name: string }>;
  invitedBy: string | null;
  expiresAt: string;
  state: string;
};

const DESCRIPTION = () =>
  t(
    "Quién entra en cada base, qué puede hacer y qué agentes actúan en su nombre.",
  );

const TRUST: Readonly<Record<string, string>> = localized(() => ({
  DISCOVERED: t("Sin aprobar"),
  APPROVED: t("Aprobado"),
  DISABLED: t("Desactivado"),
}));

const DISCOVERY: Readonly<Record<string, string>> = localized(() => ({
  CATALOG_ONLY: t("Solo se ve su catálogo"),
  REMOTE_QUERY: t("Se le puede consultar"),
  MIRROR_BUNDLE: t("Comparte copias"),
}));

const STATE_NOUN: Readonly<Record<string, string>> = localized(() => ({
  ACTIVE: t("en activo"),
  REVOKED: t("sin acceso (revocado)"),
}));

/** Whether a credential still opens anything, in words. */
function lifecycle(credential: {
  revokedAt: string | null;
  expiresAt: string | null;
  principalState?: string;
}): "ACTIVE" | "REVOKED" | "EXPIRED" {
  if (
    credential.revokedAt ||
    (credential.principalState && credential.principalState !== "ACTIVE")
  )
    return "REVOKED";
  return credential.expiresAt && new Date(credential.expiresAt) <= new Date()
    ? "EXPIRED"
    : "ACTIVE";
}

const capitalized = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);

/** When an ended agent stopped working. */
const endedAt = (agent: { revokedAt: string | null; expiresAt: string }) =>
  agent.revokedAt ?? agent.expiresAt;

/** How long a credential still works; the exact date is in its detail. */
const timeLeft = (expiresAt: string) =>
  t`Le quedan ${relativeTime(new Date().toISOString(), new Date(expiresAt).valueOf())}`;

const actionNames = (actions: readonly string[]) =>
  actions
    .map((action) =>
      action === "*"
        ? t("Todas las acciones")
        : (AGENT_ACTION_LABELS[action] ?? action),
    )
    .join(", ");

function scopeText(scopes: Scope[], nameOf: (id: string) => string): string {
  return scopes
    .map(
      (scope) =>
        `${nameOf(scope.spaceId)}: ${scope.pathPrefix ?? t("todas las carpetas")} (${scope.permissions.join(", ")})`,
    )
    .join("; ");
}

export default async function TeamAdminPage({
  searchParams,
}: {
  searchParams: Promise<{ vaultId?: string; result?: string }>;
}) {
  const query = await searchParams;
  const team = await akpOptional<TeamResponse>("/v1/operator/team");
  if (!team) {
    return (
      <main className="admin-page">
        <PageHeader title={t("Equipo")} help={DESCRIPTION()} />
        <NoAccess scene="gate">
          {t(
            "Aquí entra quien administra todo el espacio. Si necesitas cambiar un acceso, pídeselo.",
          )}
        </NoAccess>
      </main>
    );
  }

  const inUse = query.vaultId ?? (await chosenBase());
  const selected =
    team.vaults.find((vault) => vault.id === inUse) ?? team.vaults[0];
  const [{ actor }, home, federation, invited, mine] = await Promise.all([
    akp<{ actor: { id: string } | null }>("/v1/auth/session"),
    selected ? akpOptional<WorkspaceHome>("/v1/operator/workspace-home") : null,
    selected
      ? akpOptional<FederationResponse>(
          `/v1/context-fabric/peers?spaceId=${encodeURIComponent(selected.space_id)}&vaultId=${encodeURIComponent(selected.id)}`,
        )
      : null,
    akpOptional<{ invitations: Invitation[] }>("/v1/invitations"),
    akp<{ organizations: Organization[] }>("/v1/organizations"),
  ]);
  // Two organizations may each have a "Proyecto final".
  const invitable = team.spaces.map((space) => {
    const organization = mine.organizations.find(({ spaces }) =>
      spaces.some(({ id }) => id === space.id),
    );
    return {
      id: space.id,
      name:
        mine.organizations.length > 1 && organization
          ? `${space.name} (${organization.name})`
          : space.name,
    };
  });
  const waiting = (invited?.invitations ?? []).filter(
    (invitation) => invitation.state === "PENDING",
  );
  const result = organizationResult(query.result);

  async function revokeCredential(formData: FormData) {
    "use server";
    const id = String(formData.get("credentialId") ?? "");
    const kind = String(formData.get("kind") ?? "");
    if (!id || !["API_TOKEN", "PRINCIPAL_CREDENTIAL"].includes(kind)) {
      throw new Error("TEAM_CREDENTIAL_REQUIRED");
    }
    await akp(
      `/v1/operator/team/credentials/${encodeURIComponent(id)}/revoke`,
      {
        method: "POST",
        headers: { "idempotency-key": `web-team-revoke-${randomUUID()}` },
        body: JSON.stringify({ kind }),
      },
    );
    revalidatePath("/admin/team");
  }

  async function changeVaultMemberAccess(formData: FormData) {
    "use server";
    const vaultId = String(formData.get("vaultId") ?? "");
    const userId = String(formData.get("userId") ?? "");
    const action = String(formData.get("action") ?? "");
    const role = String(formData.get("role") ?? "");
    if (!vaultId || !userId || !["access", "remove"].includes(action)) {
      throw new Error("TEAM_VAULT_MEMBER_REQUIRED");
    }
    await akp(
      `/v1/operator/team/vaults/${encodeURIComponent(vaultId)}/members/${encodeURIComponent(userId)}/${action}`,
      {
        method: "POST",
        headers: { "idempotency-key": `web-team-member-${randomUUID()}` },
        body: JSON.stringify(action === "access" ? { role } : {}),
      },
    );
    revalidatePath("/admin/team");
  }

  const vaultName = (id: string | null | undefined) =>
    team.vaults.find((vault) => vault.id === id)?.name ??
    (id ? t`Base ${id.slice(0, 8)}` : null);
  const spaceName = (id: string) =>
    team.spaces.find((space) => space.id === id)?.name ??
    t`Espacio ${id.slice(0, 8)}`;
  const sessionLink = (id: string | null) =>
    id ? (
      <Link href={`/sessions/${id}`}>
        {home?.activeSessions.find((session) => session.id === id)?.purpose ??
          t("Ver su sesión de trabajo")}
      </Link>
    ) : null;

  const members = (team.vaultMemberships ?? []).filter(
    (membership) => membership.vault_id === selected?.id,
  );
  const withoutGrant = team.memberships.filter(
    (membership) =>
      membership.space_id === selected?.space_id &&
      !members.some((member) => member.user_id === membership.user_id),
  );
  const owners = agentsByOwner(team.principalCredentials);
  const agents = owners.flatMap((group) => group.agents);
  const working = agents.filter((agent) => lifecycle(agent) === "ACTIVE");
  const { latest, earlier } = latestOfEach(working);
  const credentials = [
    ...team.apiCredentials,
    ...team.principalCredentials.filter(
      (credential) => credential.principalKind !== "AGENT_PROCESS",
    ),
  ];
  const peers = federation?.peers ?? [];
  const agentCount = (userId: string) =>
    latest.filter(
      (agent) => agent.ownerUserId === userId && agent.vaultId === selected?.id,
    ).length;

  const revokeForm = (
    credential: { id: string; kind: string },
    label: string,
    name: string,
  ) => (
    <form action={revokeCredential}>
      <input type="hidden" name="credentialId" value={credential.id} />
      <input type="hidden" name="kind" value={credential.kind} />
      <ConfirmSubmit
        label={label}
        question={t`¿Revocar «${name}»? Dejará de funcionar al momento y no se puede deshacer.`}
        confirmLabel={t("Sí, revocar")}
      />
    </form>
  );

  const ended = agents
    .filter((agent) => lifecycle(agent) !== "ACTIVE")
    .sort((left, right) => endedAt(right).localeCompare(endedAt(left)));
  const last = ended[0];
  const several = team.vaults.length > 1;

  const agentRow = (agent: (typeof agents)[number]) => {
    const state = lifecycle(agent);
    const active = state === "ACTIVE";
    const session = active ? sessionLink(agent.sessionId) : null;
    return (
      <ItemRow
        key={agent.id}
        name={agent.principalName}
        toggle={t("Detalle")}
        columns={5}
        cells={
          <>
            <td className="item-name">
              <strong>{agent.principalName}</strong>
              {session || several ? (
                <small>
                  {several ? `${vaultName(agent.vaultId)}. ` : null}
                  {session}
                </small>
              ) : null}
            </td>
            <td data-label={t("De")}>
              {agent.ownerDisplayName ??
                agent.ownerEmail ??
                t("Sin propietario")}
            </td>
            <td data-label={t("Puede")}>
              {active
                ? briefActions(agent.allowedActions)
                : t("Nada, ya no entra")}
            </td>
            <td data-label={t("Estado")}>
              <Status tone={active ? "ok" : "quiet"}>{codeLabel(state)}</Status>
              <small>
                {active
                  ? timeLeft(agent.expiresAt)
                  : agent.revokedAt || state === "EXPIRED"
                    ? capitalized(timeAgo(endedAt(agent)))
                    : null}
              </small>
            </td>
          </>
        }
        action={
          !agent.revokedAt && agent.revocable ? (
            revokeForm(agent, t("Revocar agente"), agent.principalName)
          ) : !agent.revokedAt ? (
            <span className="muted">{t("No se puede revocar desde aquí")}</span>
          ) : null
        }
      >
        <p>
          {t("Puede: ")}
          {actionNames(agent.allowedActions) || t("nada")}.
          {agent.crossScope ? t(" También sirve en otros espacios.") : null}
        </p>
        <Facts
          items={[
            [t("Agente"), agent.principalId],
            [t("Credencial"), agent.id],
            [t("Nombre de la credencial"), agent.label],
            [t("Correo de su responsable"), agent.ownerEmail],
            [t("Sesión"), agent.sessionId],
            [t("Acciones"), agent.allowedActions.join(", ")],
            [t("Alcance"), scopeText(agent.scopes, spaceName)],
            [t("Versión de la política"), String(agent.policyRevision)],
            [t("Creada el"), dateTimeLabel(agent.createdAt)],
            [t("Funciona hasta el"), dateTimeLabel(agent.expiresAt)],
            [
              t("Revocada el"),
              agent.revokedAt ? dateTimeLabel(agent.revokedAt) : null,
            ],
          ]}
        />
      </ItemRow>
    );
  };
  const agentHead = (
    <thead>
      <tr>
        <th>{t("Agente")}</th>
        <th>{t("De")}</th>
        <th>{t("Puede")}</th>
        <th>{t("Estado")}</th>
        <th>
          <span className="visually-hidden">{t("Acciones")}</span>
        </th>
      </tr>
    </thead>
  );

  return (
    <main className="admin-page">
      <PageHeader
        title={t("Equipo")}
        help={DESCRIPTION()}
        actions={
          <>
            {selected ? (
              <BaseSwitcher
                bases={team.vaults}
                selected={selected}
                path="/admin/team"
              />
            ) : null}
            <Link
              className="button"
              href={`/admin/team-policies${selected ? `?vaultId=${selected.id}` : ""}`}
            >
              {t("Qué pueden decidir los agentes")}
            </Link>
            <Drawer
              label={t("Invitar")}
              title={t("Invitar a una persona")}
              icon="add"
              className="button button-primary"
            >
              <InviteForm spaces={invitable} bases={team.vaults} />
            </Drawer>
          </>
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
      {waiting.length ? (
        <Section id="invitations" title={t("Invitaciones sin aceptar")}>
          <table className="stack-table">
            <thead>
              <tr>
                <th>{t("Correo")}</th>
                <th>{t("Entrará en")}</th>
                <th>{t("Rol")}</th>
                <th>{t("Caduca")}</th>
                <th>
                  <span className="visually-hidden">{t("Acciones")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {waiting.map((invitation) => (
                <tr key={invitation.id}>
                  <td data-label={t("Correo")}>
                    <strong>{invitation.email}</strong>
                    {invitation.invitedBy ? (
                      <span className="cell-support">
                        {t`La invitó ${invitation.invitedBy}`}
                      </span>
                    ) : null}
                  </td>
                  <td data-label={t("Entrará en")}>
                    {[
                      invitation.spaceName,
                      ...invitation.bases.map(({ name }) => name),
                    ].join(", ")}
                  </td>
                  <td data-label={t("Rol")}>{roleLabel(invitation.role)}</td>
                  <td data-label={t("Caduca")}>
                    {dateTimeLabel(invitation.expiresAt)}
                  </td>
                  <td className="is-action">
                    <form action={revokeInvitation}>
                      <input
                        type="hidden"
                        name="invitationId"
                        value={invitation.id}
                      />
                      <ConfirmSubmit
                        label={t("Anular")}
                        question={t`¿Anular la invitación de ${invitation.email}? El enlace dejará de servir.`}
                        confirmLabel={t("Sí, anular")}
                      />
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      ) : null}

      {selected ? (
        <Section
          id="team-people"
          title={
            <>
              {t("Personas ")}
              <Count of={members.length + withoutGrant.length} />
            </>
          }
          help={t(
            "Reducir el rol de una persona reduce también a sus agentes en la siguiente petición. Quitarle el acceso los revoca.",
          )}
        >
          {members.length || withoutGrant.length ? (
            <table className="data is-even">
              <thead>
                <tr>
                  <th>{t("Persona")}</th>
                  <th>{t("Rol")}</th>
                  <th>{t("Puede")}</th>
                  <th className="is-number">{t("Agentes")}</th>
                  <th>
                    <span className="visually-hidden">{t("Acciones")}</span>
                  </th>
                </tr>
              </thead>
              {members.map((member) => {
                const self = member.user_id === actor?.id;
                return (
                  <ItemRow
                    key={member.id}
                    name={member.display_name}
                    toggle={self ? t("Detalle") : t("Cambiar acceso")}
                    columns={5}
                    cells={
                      <>
                        <td className="item-name">
                          <strong>{member.display_name}</strong>
                          <small>
                            {member.email}
                            {self ? t(" (eres tú)") : null}
                          </small>
                        </td>
                        <td data-label={t("Rol")}>
                          {member.enabled
                            ? roleLabel(member.role)
                            : t("Sin acceso")}
                        </td>
                        <td data-label={t("Puede")}>
                          {member.enabled
                            ? briefAbilities(member.permissions)
                            : t("Nada: se le quitó el acceso")}
                          {member.path_prefix ? (
                            <small>
                              {t("Solo en ")}
                              <code>{member.path_prefix}</code>
                            </small>
                          ) : null}
                        </td>
                        <td data-label={t("Agentes")} className="is-number">
                          {agentCount(member.user_id)}
                        </td>
                      </>
                    }
                  >
                    <p>
                      {member.enabled
                        ? abilities(member.permissions)
                        : t("Se le quitó el acceso a esta base.")}
                    </p>
                    {self ? (
                      <p className="muted">
                        {t(
                          "Tu propio acceso lo tiene que cambiar otra persona que administre la base.",
                        )}
                      </p>
                    ) : (
                      <AccessForms
                        member={member}
                        vault={selected}
                        change={changeVaultMemberAccess}
                      />
                    )}
                  </ItemRow>
                );
              })}
              {withoutGrant.map((membership) => (
                <ItemRow
                  key={membership.id}
                  name={membership.display_name}
                  toggle={t("Detalle")}
                  columns={5}
                  cells={
                    <>
                      <td className="item-name">
                        <strong>{membership.display_name}</strong>
                        <small>{membership.email}</small>
                      </td>
                      <td data-label={t("Rol")}>{t("Sin acceso propio")}</td>
                      <td data-label={t("Puede")}>
                        {selected?.visibility === "PRIVATE"
                          ? t("Nada: la base es privada")
                          : t("Lo que permita su rol en el espacio")}
                      </td>
                      <td data-label={t("Agentes")} className="is-number">
                        {agentCount(membership.user_id)}
                      </td>
                    </>
                  }
                >
                  <p>
                    {t("Pertenece al espacio ")}
                    {spaceName(membership.space_id)}
                    {t(" con el rol ")}
                    {roleLabel(membership.role)}
                    {membership.path_prefix ? (
                      <>
                        {t(", solo en la carpeta")}{" "}
                        <code>{membership.path_prefix}</code>
                      </>
                    ) : null}
                    {selected?.visibility === "PRIVATE"
                      ? t(
                          ". Esta base es privada: no la ve hasta que le des acceso.",
                        )
                      : t(". Lo que ve aquí depende de ese rol.")}
                  </p>
                  {selected && actor?.id !== membership.user_id ? (
                    <AccessForms
                      member={{ ...membership, enabled: false }}
                      vault={selected}
                      change={changeVaultMemberAccess}
                      grant
                    />
                  ) : null}
                </ItemRow>
              ))}
            </table>
          ) : (
            <Empty>{t("Nadie tiene acceso propio a esta base todavía.")}</Empty>
          )}
        </Section>
      ) : (
        <Empty>{t("No administras ninguna base de conocimiento.")}</Empty>
      )}

      <Section
        id="team-agents"
        title={
          <>
            {t("Agentes ")}
            <Count of={latest.length} />
          </>
        }
        help={t(
          "Un agente nunca puede hacer más que la persona que lo creó. Si esa persona pierde el acceso a la base, sus agentes quedan revocados.",
        )}
      >
        {working.length ? (
          <table className="data is-even">
            {agentHead}
            {latest.map(agentRow)}
          </table>
        ) : (
          <Empty
            action={
              <Link className="button" href="/agents">
                {t("Crear un agente")}
              </Link>
            }
          >
            {agents.length
              ? t("Ningún agente está en activo.")
              : t("Nadie ha creado agentes todavía.")}
          </Empty>
        )}
        {earlier.length ? (
          <details className="tech ended">
            <summary>
              {earlier.length === 1
                ? t("1 conexión más de estos agentes")
                : t`${earlier.length} conexiones más de estos agentes`}
              <span>{t("Entraron más de una vez y siguen abiertas.")}</span>
            </summary>
            <table className="data is-even">
              {agentHead}
              {earlier.map(agentRow)}
            </table>
          </details>
        ) : null}
        {last ? (
          <details className="tech ended">
            <summary>
              {ended.length === 1
                ? t("1 agente ya no funciona")
                : t`${ended.length} agentes ya no funcionan`}
              <span>
                {t`El último, «${last.principalName}»,`}{" "}
                {lifecycle(last) === "REVOKED" ? t("revocado") : t("vencido")}{" "}
                {timeAgo(endedAt(last))}
              </span>
            </summary>
            <table className="data is-even">
              {agentHead}
              {ended.map(agentRow)}
            </table>
          </details>
        ) : null}
      </Section>

      <Section
        id="team-credentials"
        title={
          <>
            {t("Otras credenciales ")}
            <Count of={credentials.length} />
          </>
        }
        help={t(
          "Tokens con los que un programa actúa como una persona o un servicio. Su valor nunca se muestra.",
        )}
      >
        {credentials.length ? (
          <table className="data is-even">
            <thead>
              <tr>
                <th>{t("Credencial")}</th>
                <th>{t("De")}</th>
                <th>{t("Puede")}</th>
                <th>{t("Estado")}</th>
                <th>
                  <span className="visually-hidden">{t("Acciones")}</span>
                </th>
              </tr>
            </thead>
            {credentials.map((credential) => {
              const state = lifecycle(credential);
              const token = credential.kind === "API_TOKEN";
              const permissions = [
                ...new Set(
                  credential.scopes.flatMap((scope) => scope.permissions),
                ),
              ];
              return (
                <ItemRow
                  key={credential.id}
                  name={credential.label}
                  toggle={t("Detalle")}
                  columns={5}
                  cells={
                    <>
                      <td className="item-name">
                        <strong>{credential.label}</strong>
                        <small>{codeLabel(credential.kind)}</small>
                      </td>
                      <td data-label={t("De")}>
                        {"principalName" in credential
                          ? credential.principalName
                          : credential.displayName}
                      </td>
                      <td data-label={t("Puede")}>
                        {state === "ACTIVE"
                          ? briefAbilities(permissions)
                          : t("Nada, ya no entra")}
                      </td>
                      <td data-label={t("Estado")}>
                        <Status tone={state === "ACTIVE" ? "ok" : "quiet"}>
                          {state === "ACTIVE"
                            ? t("Activa")
                            : state === "REVOKED"
                              ? t("Revocada")
                              : t("Vencida")}
                        </Status>
                        <small>
                          {state === "REVOKED"
                            ? credential.revokedAt
                              ? capitalized(timeAgo(credential.revokedAt))
                              : null
                            : credential.expiresAt
                              ? state === "EXPIRED"
                                ? capitalized(timeAgo(credential.expiresAt))
                                : timeLeft(credential.expiresAt)
                              : t("No caduca")}
                        </small>
                      </td>
                    </>
                  }
                  action={
                    credential.revokedAt ? null : credential.revocable ? (
                      revokeForm(
                        credential,
                        token ? t("Revocar token") : t("Revocar credencial"),
                        credential.label,
                      )
                    ) : (
                      <span className="muted">
                        {t("Llega más allá de lo que administras")}
                      </span>
                    )
                  }
                >
                  <p>
                    {abilities(permissions)}
                    {credential.crossScope
                      ? t(" También sirve en otros espacios.")
                      : null}
                  </p>
                  <Facts
                    items={[
                      [t("Credencial"), credential.id],
                      [
                        t("Titular"),
                        "userId" in credential
                          ? credential.userId
                          : credential.principalId,
                      ],
                      [
                        t("Alcance visible"),
                        scopeText(credential.scopes, spaceName),
                      ],
                      [t("Creada el"), dateTimeLabel(credential.createdAt)],
                      [
                        t("Funciona hasta el"),
                        credential.expiresAt
                          ? dateTimeLabel(credential.expiresAt)
                          : null,
                      ],
                      [
                        t("Revocada el"),
                        credential.revokedAt
                          ? dateTimeLabel(credential.revokedAt)
                          : null,
                      ],
                    ]}
                  />
                </ItemRow>
              );
            })}
          </table>
        ) : (
          <Empty>{t("No hay otras credenciales.")}</Empty>
        )}
      </Section>

      {peers.length ? (
        <Section
          id="team-peers"
          title={
            <>
              {t("Otros servidores conectados ")}
              <Count of={peers.length} />
            </>
          }
          description={t`Instalaciones de AKP que ${selected?.name ?? t("esta base")} puede consultar.`}
        >
          <table className="data is-even">
            <thead>
              <tr>
                <th>{t("Servidor")}</th>
                <th>{t("Confianza")}</th>
                <th>{t("Conexión")}</th>
                <th>{t("Último contacto")}</th>
                <th>
                  <span className="visually-hidden">{t("Acciones")}</span>
                </th>
              </tr>
            </thead>
            {peers.map((peer) => (
              <ItemRow
                key={peer.id}
                name={peer.displayName}
                toggle={t("Detalle")}
                columns={5}
                cells={
                  <>
                    <td className="item-name">
                      <strong>{peer.displayName}</strong>
                    </td>
                    <td data-label={t("Confianza")}>
                      <Status
                        tone={peer.trustState === "APPROVED" ? "ok" : "quiet"}
                      >
                        {TRUST[peer.trustState] ?? peer.trustState}
                      </Status>
                    </td>
                    <td data-label={t("Conexión")}>
                      {DISCOVERY[peer.discoveryMode] ?? peer.discoveryMode}
                    </td>
                    <td data-label={t("Último contacto")}>
                      {peer.lastSeenAt
                        ? dateTimeLabel(peer.lastSeenAt)
                        : t("Ninguno todavía")}
                    </td>
                  </>
                }
              >
                <Facts
                  items={[
                    [t("Clave"), peer.peerKey],
                    [t("Identificador"), peer.id],
                    [t("Versión"), peer.revision],
                  ]}
                />
              </ItemRow>
            ))}
          </table>
        </Section>
      ) : null}

      <footer className="page-reference">
        <Drawer label={t("Qué permite cada rol")}>
          <ul className="roles">
            {VAULT_ROLES.map((role) => (
              <li key={role}>
                <h3>{roleLabel(role)}</h3>
                <p>{ROLE_EFFECT[role]}</p>
                <ul aria-label={t`Lo que puede hacer: ${roleLabel(role)}`}>
                  {ABILITIES.map(({ icon, label, roles }) => {
                    const can = roles.includes(role);
                    return (
                      <li
                        key={icon}
                        className={can ? "is-allowed" : undefined}
                        data-tip={label}
                      >
                        <Icon name={icon} size={16} />
                        <span className="visually-hidden">
                          {can ? label : t`No: ${label}`}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
        </Drawer>
        <Drawer label={t("Rol de cada persona en sus espacios")}>
          <table className="stack-table">
            <thead>
              <tr>
                <th>{t("Persona")}</th>
                <th>{t("Espacio")}</th>
                <th>{t("Rol")}</th>
                <th>{t("Carpetas")}</th>
              </tr>
            </thead>
            <tbody>
              {team.memberships.map((membership) => (
                <tr key={membership.id}>
                  <td data-label={t("Persona")}>
                    {membership.display_name}
                    <br />
                    <small>{membership.email}</small>
                  </td>
                  <td data-label={t("Espacio")}>
                    {spaceName(membership.space_id)}
                  </td>
                  <td data-label={t("Rol")}>{roleLabel(membership.role)}</td>
                  <td data-label={t("Carpetas")}>
                    {membership.path_prefix ? (
                      <code>{membership.path_prefix}</code>
                    ) : (
                      t("Todas")
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Drawer>
        <TechDetails summary={t("Todas las identidades registradas")}>
          <table className="stack-table">
            <thead>
              <tr>
                <th>{t("Identidad")}</th>
                <th>{t("Tipo y estado")}</th>
                <th>{t("Base y sesión")}</th>
                <th>{t("Acciones")}</th>
              </tr>
            </thead>
            <tbody>
              {team.principals.map((principal) => (
                <tr key={principal.id}>
                  <td data-label={t("Identidad")}>
                    {principal.display_name}
                    <br />
                    <code>{principal.id}</code>
                  </td>
                  <td data-label={t("Tipo y estado")}>
                    {codeLabel(principal.kind)},{" "}
                    {STATE_NOUN[principal.state] ?? principal.state}
                  </td>
                  <td data-label={t("Base y sesión")}>
                    {vaultName(principal.vault_id) ?? t("Sin base")}
                    {principal.session_id ? (
                      <>
                        <br />
                        <code>{principal.session_id}</code>
                      </>
                    ) : null}
                  </td>
                  <td data-label={t("Acciones")}>
                    {actionNames(principal.allowed_actions) || t("Ninguna")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TechDetails>
      </footer>
    </main>
  );
}

function Count({ of }: { of: number }) {
  return <span className="count">{of}</span>;
}

/** Giving another role and taking the access away, each its own form. */
function AccessForms({
  member,
  vault,
  change,
  grant = false,
}: {
  /** Whoever has no access of their own to the base yet. */
  grant?: boolean;
  member: Pick<
    TeamResponse["vaultMemberships"][number],
    "user_id" | "role" | "display_name" | "path_prefix" | "enabled"
  >;
  vault: { id: string; name: string };
  change: (formData: FormData) => Promise<void>;
}) {
  return (
    <div className="access-forms">
      <form action={change} className="form-line">
        <input type="hidden" name="vaultId" value={vault.id} />
        <input type="hidden" name="userId" value={member.user_id} />
        <input type="hidden" name="action" value="access" />
        <Field label={t("Rol nuevo")}>
          <select
            name="role"
            defaultValue={member.role}
            aria-label={t`Rol de ${member.display_name}`}
          >
            {VAULT_ROLES.map((role) => (
              <option key={role} value={role}>
                {roleLabel(role)}
              </option>
            ))}
          </select>
        </Field>
        <button type="submit">
          {grant ? t("Dar acceso") : t("Aplicar rol")}
        </button>
        <p className="muted">
          {grant
            ? t(
                "Vale solo para esta base, y puede quitar permisos de su rol en el espacio, no añadirlos. Para que pueda más, cambia su rol en el espacio.",
              )
            : `${t("Sustituye a los permisos actuales al momento")}${
                member.path_prefix
                  ? t(
                      " y vale para toda la base: se pierde el límite de carpeta.",
                    )
                  : t(", en toda la base.")
              }`}
        </p>
      </form>
      {member.enabled ? (
        <form action={change}>
          <input type="hidden" name="vaultId" value={vault.id} />
          <input type="hidden" name="userId" value={member.user_id} />
          <input type="hidden" name="action" value="remove" />
          <ConfirmSubmit
            label={t("Quitar acceso")}
            question={t`¿Quitar a ${member.display_name} el acceso a ${vault.name}? Sus agentes en esta base quedan revocados y eso no se puede deshacer. El acceso se le puede volver a dar.`}
            confirmLabel={t("Sí, quitar")}
          />
        </form>
      ) : null}
    </div>
  );
}
