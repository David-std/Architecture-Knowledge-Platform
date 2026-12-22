import { randomUUID } from "node:crypto";
import Link from "next/link";
import { revalidatePath } from "next/cache";
import { akp, akpOptional } from "../../../lib/api";
import { agentsByOwner } from "../../../lib/agent-owners";
import { codeLabel, dateTimeLabel, roleLabel } from "../../../lib/labels";
import { ROLE_EFFECT, VAULT_ROLES, abilities } from "../../../lib/roles";
import { ConfirmSubmit } from "../../components/confirm-submit";
import {
  Empty,
  Notice,
  PageHeader,
  Row,
  Rows,
  Section,
  Status,
  TechDetails,
} from "../../components/ui";
import { AGENT_ACTION_LABELS } from "../../agents/agent-types";
import { BaseSwitcher } from "../base-switcher";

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

const DESCRIPTION =
  "Quién entra en cada base, qué puede hacer y qué agentes actúan en su nombre.";

const TRUST: Readonly<Record<string, string>> = {
  DISCOVERED: "Sin aprobar",
  APPROVED: "Aprobado",
  DISABLED: "Desactivado",
};

const DISCOVERY: Readonly<Record<string, string>> = {
  CATALOG_ONLY: "Solo se ve su catálogo",
  REMOTE_QUERY: "Se le puede consultar",
  MIRROR_BUNDLE: "Comparte copias",
};

const STATE_NOUN: Readonly<Record<string, string>> = {
  ACTIVE: "en activo",
  REVOKED: "sin acceso (revocado)",
};

/** Ended agents kept in view; the rest stay one press away. */
const ENDED_SHOWN = 3;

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

const actionNames = (actions: readonly string[]) =>
  actions
    .map((action) =>
      action === "*"
        ? "Todas las acciones"
        : (AGENT_ACTION_LABELS[action] ?? action),
    )
    .join(", ");

function scopeText(scopes: Scope[]): string {
  return scopes
    .map(
      (scope) =>
        `${scope.spaceId}: ${scope.pathPrefix ?? "todas las carpetas"} (${scope.permissions.join(", ")})`,
    )
    .join("; ");
}

export default async function TeamAdminPage({
  searchParams,
}: {
  searchParams: Promise<{ vaultId?: string; notice?: string }>;
}) {
  const query = await searchParams;
  const team = await akpOptional<TeamResponse>("/v1/operator/team");
  if (!team) {
    return (
      <main className="admin-page">
        <PageHeader title="Equipo" description={DESCRIPTION} />
        <Empty
          action={
            <Link className="button" href="/agents">
              Ver mis agentes
            </Link>
          }
        >
          Esta página es para quien administra todo el espacio. Si necesitas
          cambiar un acceso, pídeselo a esa persona.
        </Empty>
      </main>
    );
  }

  const selected =
    team.vaults.find((vault) => vault.id === query.vaultId) ?? team.vaults[0];
  const [{ actor }, home, federation] = await Promise.all([
    akp<{ actor: { id: string } | null }>("/v1/auth/session"),
    selected ? akpOptional<WorkspaceHome>("/v1/operator/workspace-home") : null,
    selected
      ? akpOptional<FederationResponse>(
          `/v1/context-fabric/peers?spaceId=${encodeURIComponent(selected.space_id)}&vaultId=${encodeURIComponent(selected.id)}`,
        )
      : null,
  ]);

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
    (id ? `Base ${id.slice(0, 8)}` : null);
  const spaceName = (id: string) =>
    team.spaces.find((space) => space.id === id)?.name ??
    `Espacio ${id.slice(0, 8)}`;
  const sessionLink = (id: string | null) =>
    id ? (
      <Link href={`/sessions/${id}`}>
        {home?.activeSessions.find((session) => session.id === id)?.purpose ??
          "Ver su sesión de trabajo"}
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
  const credentials = [
    ...team.apiCredentials,
    ...team.principalCredentials.filter(
      (credential) => credential.principalKind !== "AGENT_PROCESS",
    ),
  ];
  const peers = federation?.peers ?? [];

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
        question={`¿Revocar «${name}»? Dejará de funcionar al momento y no se puede deshacer.`}
        confirmLabel="Sí, revocar"
      />
    </form>
  );

  const agentRow = (agent: (typeof agents)[number]) => {
    const state = lifecycle(agent);
    return (
      <Row
        key={agent.id}
        title={agent.principalName}
        status={
          <Status tone={state === "ACTIVE" ? "ok" : "quiet"}>
            {codeLabel(state)}
          </Status>
        }
        summary={
          state === "ACTIVE" ? actionNames(agent.allowedActions) || null : null
        }
        meta={[
          vaultName(agent.vaultId),
          state === "REVOKED"
            ? agent.revokedAt
              ? `Revocado el ${dateTimeLabel(agent.revokedAt)}`
              : null
            : state === "EXPIRED"
              ? `Venció el ${dateTimeLabel(agent.expiresAt)}`
              : `Funciona hasta el ${dateTimeLabel(agent.expiresAt)}`,
          state === "ACTIVE" ? sessionLink(agent.sessionId) : null,
          agent.crossScope ? "También sirve en otros espacios" : null,
        ]}
        detail={
          <TechDetails
            items={[
              ["Agente", agent.principalId],
              ["Credencial", agent.id],
              ["Nombre de la credencial", agent.label],
              ["Sesión", agent.sessionId],
              ["Acciones", agent.allowedActions.join(", ")],
              ["Alcance", scopeText(agent.scopes)],
              ["Versión de la política", String(agent.policyRevision)],
              ["Creada el", dateTimeLabel(agent.createdAt)],
            ]}
          />
        }
        action={
          !agent.revokedAt && agent.revocable ? (
            revokeForm(agent, "Revocar agente", agent.principalName)
          ) : !agent.revokedAt ? (
            <span className="muted">No se puede revocar desde aquí</span>
          ) : null
        }
      />
    );
  };

  return (
    <main className="admin-page">
      <PageHeader
        title="Equipo"
        description={DESCRIPTION}
        state={
          <>
            {selected ? (
              <BaseSwitcher
                bases={team.vaults}
                selected={selected}
                path="/admin/team"
              />
            ) : null}
            <span>
              {working.length === 1
                ? "1 agente en activo"
                : `${working.length} agentes en activo`}
            </span>
          </>
        }
        actions={
          <Link
            className="button"
            href={`/admin/team-policies${selected ? `?vaultId=${selected.id}` : ""}`}
          >
            Qué pueden decidir los agentes
          </Link>
        }
      />
      {query.notice ? (
        <Notice role="status">
          <p>{query.notice}</p>
        </Notice>
      ) : null}

      {selected ? (
        <Section
          id="team-people"
          title={`Personas en ${selected.name}`}
          description="Reducir el rol de una persona reduce también a sus agentes en la siguiente petición. Quitarle el acceso los revoca."
        >
          {members.length || withoutGrant.length ? (
            <Rows>
              {members.map((member) => (
                <Row
                  key={member.id}
                  title={member.display_name}
                  status={
                    <Status tone="quiet">
                      {member.enabled ? roleLabel(member.role) : "Sin acceso"}
                    </Status>
                  }
                  summary={
                    member.enabled
                      ? abilities(member.permissions)
                      : "Se le quitó el acceso a esta base."
                  }
                  meta={[
                    member.email,
                    member.path_prefix ? (
                      <>
                        Solo la carpeta <code>{member.path_prefix}</code>
                      </>
                    ) : null,
                  ]}
                  detail={
                    member.user_id === actor?.id ? (
                      <p className="row-meta">
                        Eres tú. Tu propio acceso lo tiene que cambiar otra
                        persona que administre la base.
                      </p>
                    ) : (
                      <details>
                        <summary>
                          Cambiar acceso
                          <span className="visually-hidden">
                            {" "}
                            de {member.display_name}
                          </span>
                        </summary>
                        <div className="form-stack">
                          <p className="muted">
                            El rol nuevo sustituye a los permisos actuales al
                            momento
                            {member.path_prefix
                              ? " y vale para toda la base: se pierde el límite de carpeta."
                              : ", en toda la base."}
                          </p>
                          <form
                            action={changeVaultMemberAccess}
                            className="form-line"
                          >
                            <input
                              type="hidden"
                              name="vaultId"
                              value={selected.id}
                            />
                            <input
                              type="hidden"
                              name="userId"
                              value={member.user_id}
                            />
                            <input type="hidden" name="action" value="access" />
                            <label>
                              Rol
                              <select
                                name="role"
                                defaultValue={member.role}
                                aria-label={`Rol de ${member.display_name}`}
                              >
                                {VAULT_ROLES.map((role) => (
                                  <option key={role} value={role}>
                                    {roleLabel(role)}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <button type="submit">Aplicar rol</button>
                          </form>
                          {member.enabled ? (
                            <form action={changeVaultMemberAccess}>
                              <input
                                type="hidden"
                                name="vaultId"
                                value={selected.id}
                              />
                              <input
                                type="hidden"
                                name="userId"
                                value={member.user_id}
                              />
                              <input
                                type="hidden"
                                name="action"
                                value="remove"
                              />
                              <ConfirmSubmit
                                label="Quitar acceso"
                                question={`¿Quitar a ${member.display_name} el acceso a ${selected.name}? Sus agentes en esta base quedan revocados y eso no se puede deshacer. El acceso se le puede volver a dar.`}
                                confirmLabel="Sí, quitar"
                              />
                            </form>
                          ) : null}
                        </div>
                      </details>
                    )
                  }
                />
              ))}
              {withoutGrant.map((membership) => (
                <Row
                  key={membership.id}
                  title={membership.display_name}
                  status={
                    <Status tone="quiet">Sin acceso propio a esta base</Status>
                  }
                  summary={`Pertenece al espacio ${spaceName(membership.space_id)} con el rol ${roleLabel(membership.role)}. Lo que ve aquí depende de ese rol.`}
                  meta={[
                    membership.email,
                    membership.path_prefix ? (
                      <>
                        Solo la carpeta <code>{membership.path_prefix}</code>
                      </>
                    ) : null,
                  ]}
                />
              ))}
            </Rows>
          ) : (
            <Empty>Nadie tiene acceso propio a esta base todavía.</Empty>
          )}
          <details className="tech">
            <summary>Qué permite cada rol</summary>
            <dl className="facts">
              {VAULT_ROLES.map((role) => (
                <div key={role} style={{ display: "contents" }}>
                  <dt>{roleLabel(role)}</dt>
                  <dd>{ROLE_EFFECT[role]}</dd>
                </div>
              ))}
            </dl>
          </details>
          <details className="tech">
            <summary>Rol de cada persona en sus espacios</summary>
            <table className="stack-table">
              <thead>
                <tr>
                  <th>Persona</th>
                  <th>Espacio</th>
                  <th>Rol</th>
                  <th>Carpetas</th>
                </tr>
              </thead>
              <tbody>
                {team.memberships.map((membership) => (
                  <tr key={membership.id}>
                    <td data-label="Persona">
                      {membership.display_name}
                      <br />
                      <small>{membership.email}</small>
                    </td>
                    <td data-label="Espacio">
                      {spaceName(membership.space_id)}
                    </td>
                    <td data-label="Rol">{roleLabel(membership.role)}</td>
                    <td data-label="Carpetas">
                      {membership.path_prefix ? (
                        <code>{membership.path_prefix}</code>
                      ) : (
                        "Todas"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </Section>
      ) : (
        <Empty>No administras ninguna base de conocimiento.</Empty>
      )}

      <Section
        id="team-agents"
        title="Agentes"
        description="Cada agente pertenece a quien lo creó y nunca puede hacer más que esa persona. Si la persona pierde el acceso a la base, sus agentes quedan revocados."
      >
        {owners.length ? (
          owners.map((group) => {
            const current = group.agents.filter(
              (agent) => lifecycle(agent) === "ACTIVE",
            );
            const ended = group.agents
              .filter((agent) => lifecycle(agent) !== "ACTIVE")
              .sort((left, right) =>
                (right.revokedAt ?? right.expiresAt).localeCompare(
                  left.revokedAt ?? left.expiresAt,
                ),
              );
            return (
              <div key={group.ownerUserId} className="owner-group">
                <h3>
                  De {group.ownerName}
                  {group.ownerEmail && group.ownerEmail !== group.ownerName ? (
                    <small className="muted"> {group.ownerEmail}</small>
                  ) : null}
                </h3>
                <Rows>
                  {[...current, ...ended.slice(0, ENDED_SHOWN)].map(agentRow)}
                </Rows>
                {ended.length > ENDED_SHOWN ? (
                  <details className="tech">
                    <summary>
                      {ended.length - ENDED_SHOWN === 1
                        ? "Ver otro agente que ya no funciona"
                        : `Ver otros ${ended.length - ENDED_SHOWN} agentes que ya no funcionan`}
                    </summary>
                    <Rows>{ended.slice(ENDED_SHOWN).map(agentRow)}</Rows>
                  </details>
                ) : null}
              </div>
            );
          })
        ) : (
          <Empty
            action={
              <Link className="button" href="/agents">
                Crear un agente
              </Link>
            }
          >
            Nadie ha creado agentes todavía.
          </Empty>
        )}
      </Section>

      <Section
        id="team-credentials"
        title="Otras credenciales"
        description="Tokens con los que un programa actúa como una persona o un servicio. Su valor nunca se muestra."
      >
        {credentials.length ? (
          <Rows>
            {credentials.map((credential) => {
              const state = lifecycle(credential);
              const token = credential.kind === "API_TOKEN";
              const owner = token
                ? (credential as TeamResponse["apiCredentials"][number])
                    .displayName
                : (credential as TeamResponse["principalCredentials"][number])
                    .principalName;
              const permissions = [
                ...new Set(
                  credential.scopes.flatMap((scope) => scope.permissions),
                ),
              ];
              return (
                <Row
                  key={credential.id}
                  title={credential.label}
                  status={
                    <Status tone={state === "ACTIVE" ? "ok" : "quiet"}>
                      {state === "ACTIVE"
                        ? "Activa"
                        : state === "REVOKED"
                          ? "Revocada"
                          : "Vencida"}
                    </Status>
                  }
                  summary={`${codeLabel(credential.kind)} de ${owner}. ${abilities(permissions)}`}
                  meta={[
                    state === "REVOKED"
                      ? credential.revokedAt
                        ? `Revocada el ${dateTimeLabel(credential.revokedAt)}`
                        : null
                      : credential.expiresAt
                        ? `${state === "EXPIRED" ? "Venció" : "Funciona hasta"} el ${dateTimeLabel(credential.expiresAt)}`
                        : "No caduca",
                    credential.crossScope
                      ? "También sirve en otros espacios"
                      : null,
                  ]}
                  detail={
                    <TechDetails
                      items={[
                        ["Credencial", credential.id],
                        [
                          "Titular",
                          "userId" in credential
                            ? credential.userId
                            : credential.principalId,
                        ],
                        ["Alcance visible", scopeText(credential.scopes)],
                        ["Creada el", dateTimeLabel(credential.createdAt)],
                      ]}
                    />
                  }
                  action={
                    credential.revokedAt ? null : credential.revocable ? (
                      revokeForm(
                        credential,
                        token ? "Revocar token" : "Revocar credencial",
                        credential.label,
                      )
                    ) : (
                      <span className="muted">
                        Llega más allá de lo que administras
                      </span>
                    )
                  }
                />
              );
            })}
          </Rows>
        ) : (
          <Empty>No hay otras credenciales.</Empty>
        )}
        <TechDetails summary="Todas las identidades registradas">
          <table className="stack-table">
            <thead>
              <tr>
                <th>Identidad</th>
                <th>Tipo y estado</th>
                <th>Base y sesión</th>
                <th>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {team.principals.map((principal) => (
                <tr key={principal.id}>
                  <td data-label="Identidad">
                    {principal.display_name}
                    <br />
                    <code>{principal.id}</code>
                  </td>
                  <td data-label="Tipo y estado">
                    {codeLabel(principal.kind)},{" "}
                    {STATE_NOUN[principal.state] ?? principal.state}
                  </td>
                  <td data-label="Base y sesión">
                    {vaultName(principal.vault_id) ?? "Sin base"}
                    {principal.session_id ? (
                      <>
                        <br />
                        <code>{principal.session_id}</code>
                      </>
                    ) : null}
                  </td>
                  <td data-label="Acciones">
                    {actionNames(principal.allowed_actions) || "Ninguna"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TechDetails>
      </Section>

      {selected && federation ? (
        <Section
          id="team-peers"
          title="Otros servidores conectados"
          description={`Instalaciones de AKP que ${selected.name} puede consultar.`}
        >
          {peers.length ? (
            <Rows>
              {peers.map((peer) => (
                <Row
                  key={peer.id}
                  title={peer.displayName}
                  status={
                    <Status
                      tone={peer.trustState === "APPROVED" ? "ok" : "quiet"}
                    >
                      {TRUST[peer.trustState] ?? peer.trustState}
                    </Status>
                  }
                  meta={[
                    DISCOVERY[peer.discoveryMode] ?? peer.discoveryMode,
                    peer.lastSeenAt
                      ? `Último contacto el ${dateTimeLabel(peer.lastSeenAt)}`
                      : "Sin contacto todavía",
                  ]}
                  detail={
                    <TechDetails
                      items={[
                        ["Clave", peer.peerKey],
                        ["Identificador", peer.id],
                        ["Versión", peer.revision],
                      ]}
                    />
                  }
                />
              ))}
            </Rows>
          ) : (
            <Empty>No hay otros servidores conectados.</Empty>
          )}
        </Section>
      ) : null}

      {selected ? (
        <Section id="team-more" title={`Más sobre ${selected.name}`}>
          <ul className="link-list">
            <li>
              <Link href="/admin/health">
                Si funciona y si la búsqueda está al día
              </Link>
            </li>
            <li>
              <Link href={`/admin/assurance?vaultId=${selected.id}`}>
                Problemas de calidad del conocimiento
              </Link>
            </li>
            <li>
              <Link href={`/admin/connectors?vaultId=${selected.id}`}>
                Conectores con otras herramientas
              </Link>
            </li>
            <li>
              <Link href="/reviews">Revisiones pendientes</Link>
            </li>
            <li>
              <Link href="/">Sesiones de trabajo activas</Link>
            </li>
            <li>
              <Link href={`/admin/profiles?vaultId=${selected.id}`}>
                Perfil de conocimiento en uso
              </Link>
            </li>
            <li>
              <Link href="/admin/spaces">Espacios y versiones publicadas</Link>
            </li>
          </ul>
        </Section>
      ) : null}
    </main>
  );
}
