import { randomUUID } from "node:crypto";
import Link from "next/link";
import { revalidatePath } from "next/cache";
import { akp, akpOptional } from "../../../lib/api";
import { agentsByOwner } from "../../../lib/agent-owners";
import { codeLabel, dateTimeLabel } from "../../../lib/labels";
import { ConfirmSubmit } from "../../components/confirm-submit";
import { AGENT_ACTION_LABELS } from "../../agents/agent-types";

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
  pendingReviews: Array<{
    id: string;
    vault_id: string;
    status: string;
    created_at: string;
    updated_at: string;
  }>;
  activeSessions: Array<{
    id: string;
    vault_id: string;
    purpose: string;
    revision_set_hash: string | null;
    pinned_at: string | null;
    updated_at: string;
  }>;
};

type Health = {
  indexes: Array<{
    vault_id: string;
    corpus_revision: string | null;
    lexical_revision: string | null;
    vector_revision: string | null;
    graph_revision: string | null;
    context_pack_revision: string | null;
    status: string;
    warnings: string[];
  }>;
  connectors: Array<{
    id: string;
    vault_id: string;
    connector_key: string;
    source_system: string;
    state: string;
    applied_sequence: number | string;
    pending_events: number;
    gap_events: number;
    uncertain_acl_objects: number;
    tombstones: number;
    last_event_at: string | null;
  }>;
  assurance: {
    openFindings: Array<{
      id: string;
      vault_id: string;
      severity: string;
      detector: string;
      code: string;
      summary: string;
      status: string;
      last_seen_at: string;
    }>;
  };
};

type ProfilesResponse = {
  active: {
    source: string;
    revisionId: string | null;
    profileId: string;
    version: string;
    profileHash: string;
    status: string;
  };
  revisions: Array<{ id: string; status: string }>;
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

function short(value: string | null | undefined): string {
  return value ? value.slice(0, 12) : "—";
}

const VAULT_ROLES = [
  "VIEWER",
  "CONTRIBUTOR",
  "CURATOR",
  "REVIEWER",
  "ARCHITECT",
  "ADMIN",
] as const;

function scopeLabel(scopes: Scope[]): string {
  if (!scopes.length) return "—";
  return scopes
    .map(
      (scope) =>
        `${short(scope.spaceId)}:${scope.pathPrefix ?? "*"} [${scope.permissions.join(", ")}]`,
    )
    .join(" · ");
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
      <main>
        <h1>Administración de equipo</h1>
        <div className="card">
          Esta vista requiere permiso de administración sobre todo el espacio.
        </div>
      </main>
    );
  }

  const selected =
    team.vaults.find((vault) => vault.id === query.vaultId) ?? team.vaults[0];

  let home: WorkspaceHome | null = null;
  let health: Health | null = null;
  let profiles: ProfilesResponse | null = null;
  let federation: FederationResponse | null = null;
  if (selected) {
    [home, health, profiles, federation] = await Promise.all([
      akp<WorkspaceHome>("/v1/operator/workspace-home"),
      akp<Health>("/v1/operator/health"),
      akp<ProfilesResponse>(
        `/v1/schema/profiles?spaceId=${encodeURIComponent(selected.space_id)}&vaultId=${encodeURIComponent(selected.id)}`,
      ),
      akp<FederationResponse>(
        `/v1/context-fabric/peers?spaceId=${encodeURIComponent(selected.space_id)}&vaultId=${encodeURIComponent(selected.id)}`,
      ),
    ]);
  }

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
    team.vaults.find((vault) => vault.id === id)?.name ?? short(id);
  const actionNames = (actions: readonly string[]) =>
    actions
      .map((action) =>
        action === "*" ? "Todas" : (AGENT_ACTION_LABELS[action] ?? action),
      )
      .join(" · ") || "—";

  const ownerGroups = agentsByOwner(team.principalCredentials);
  const vaultMembers =
    team.vaultMemberships?.filter(
      (membership) => membership.vault_id === selected?.id,
    ) ?? [];

  const pendingReviews =
    home?.pendingReviews.filter((review) => review.vault_id === selected?.id) ??
    [];
  const sessions =
    home?.activeSessions.filter(
      (session) => session.vault_id === selected?.id,
    ) ?? [];
  const indexes =
    health?.indexes.filter((index) => index.vault_id === selected?.id) ?? [];
  const connectors =
    health?.connectors.filter(
      (connector) => connector.vault_id === selected?.id,
    ) ?? [];
  const findings =
    health?.assurance.openFindings.filter(
      (finding) => finding.vault_id === selected?.id,
    ) ?? [];

  return (
    <main>
      <p className="muted">
        Personas, agentes, credenciales y estado de cada base de conocimiento
      </p>
      <h1>Equipo</h1>
      {query.notice ? <p className="card">{query.notice}</p> : null}

      <div className="kpi-compact-grid">
        <section className="kpi-compact-card">
          <span className="kpi-compact-label">Espacios que administras</span>
          <span className="kpi-compact-value">{team.spaces.length}</span>
        </section>
        <section className="kpi-compact-card">
          <span className="kpi-compact-label">Personas</span>
          <span className="kpi-compact-value">{team.memberships.length}</span>
        </section>
        <section className="kpi-compact-card">
          <span className="kpi-compact-label">Identidades</span>
          <span className="kpi-compact-value">{team.principals.length}</span>
        </section>
        <section className="kpi-compact-card">
          <span className="kpi-compact-label">Credenciales visibles</span>
          <span className="kpi-compact-value">
            {team.apiCredentials.length + team.principalCredentials.length}
          </span>
        </section>
      </div>

      <h2>Espacios</h2>
      <section className="card">
        {team.spaces.length ? (
          <table className="stack-table">
            <thead>
              <tr>
                <th>Espacio</th>
                <th>Visibilidad</th>
                <th>Bases de conocimiento</th>
              </tr>
            </thead>
            <tbody>
              {team.spaces.map((space) => (
                <tr key={space.id}>
                  <td data-label="Espacio">
                    <strong>{space.name}</strong>
                    <br />
                    <code>{short(space.id)}</code> · {space.slug}
                  </td>
                  <td data-label="Visibilidad">
                    {codeLabel(space.visibility)}
                  </td>
                  <td data-label="Bases de conocimiento">
                    {team.vaults
                      .filter((vault) => vault.space_id === space.id)
                      .map((vault) => (
                        <span key={vault.id}>
                          <Link href={`/admin/team?vaultId=${vault.id}`}>
                            {vault.name}
                          </Link>{" "}
                          <code>{short(vault.current_revision)}</code>
                          <br />
                        </span>
                      ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">No administras ningún espacio completo.</p>
        )}
      </section>

      <h2>Personas por espacio</h2>
      <section className="card">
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
                  {team.spaces.find((space) => space.id === membership.space_id)
                    ?.name ?? short(membership.space_id)}
                </td>
                <td data-label="Rol">{membership.role}</td>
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
      </section>

      <h2>Identidades</h2>
      <section className="card">
        <table className="stack-table">
          <thead>
            <tr>
              <th>Identidad</th>
              <th>Tipo y estado</th>
              <th>Sesión y base</th>
              <th>Acciones</th>
            </tr>
          </thead>
          <tbody>
            {team.principals.map((principal) => (
              <tr key={principal.id}>
                <td data-label="Identidad">
                  {principal.display_name}
                  <br />
                  <code>{short(principal.id)}</code>
                </td>
                <td data-label="Tipo y estado">
                  <span className="badge">{codeLabel(principal.kind)}</span>{" "}
                  <span className="badge">{codeLabel(principal.state)}</span>
                </td>
                <td data-label="Sesión y base">
                  sesión <code>{short(principal.session_id)}</code>
                  <br />
                  base {vaultName(principal.vault_id)}
                </td>
                <td data-label="Acciones">
                  <small>{actionNames(principal.allowed_actions)}</small>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <h2>Agentes por miembro</h2>
      <section className="card">
        <p className="muted">
          Cada agente pertenece al miembro que lo emitió y nunca puede hacer más
          que su propietario en el vault. Si el propietario pierde el acceso al
          vault, sus agentes quedan revocados.
        </p>
        {ownerGroups.length ? (
          ownerGroups.map((group) => (
            <div key={group.ownerUserId} className="agent-owner-group">
              <h3>
                {group.ownerName}{" "}
                <small className="muted">
                  {group.ownerEmail ?? short(group.ownerUserId)} ·{" "}
                  {group.agents.length}{" "}
                  {group.agents.length === 1 ? "agente" : "agentes"}
                </small>
              </h3>
              <table className="stack-table">
                <thead>
                  <tr>
                    <th>Agente</th>
                    <th>Base y sesión</th>
                    <th>Acciones</th>
                    <th>Estado</th>
                    <th>Acción</th>
                  </tr>
                </thead>
                <tbody>
                  {group.agents.map((agent) => (
                    <tr key={agent.id}>
                      <td data-label="Agente">
                        {agent.principalName}
                        <br />
                        <code>{short(agent.principalId)}</code>
                      </td>
                      <td data-label="Base y sesión">
                        base {vaultName(agent.vaultId)}
                        <br />
                        sesión <code>{short(agent.sessionId)}</code>
                      </td>
                      <td data-label="Acciones">
                        <small>{actionNames(agent.allowedActions)}</small>
                      </td>
                      <td data-label="Estado">
                        <span className="badge">
                          {agent.principalState === "ACTIVE" && !agent.revokedAt
                            ? "Activo"
                            : "Revocado"}
                        </span>
                        <br />
                        <small>expira {dateTimeLabel(agent.expiresAt)}</small>
                      </td>
                      <td data-label="Acción">
                        {!agent.revokedAt && agent.revocable ? (
                          <form action={revokeCredential}>
                            <input
                              type="hidden"
                              name="credentialId"
                              value={agent.id}
                            />
                            <input
                              type="hidden"
                              name="kind"
                              value={agent.kind}
                            />
                            <ConfirmSubmit
                              label="Revocar agente"
                              question={`¿Revocar «${agent.principalName}»? Dejará de funcionar al momento y no se puede deshacer.`}
                              confirmLabel="Sí, revocar"
                            />
                          </form>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))
        ) : (
          <p className="muted">Ningún miembro ha emitido agentes todavía.</p>
        )}
      </section>

      {selected ? (
        <>
          <h2>Acceso a la base · {selected.name}</h2>
          <section className="card">
            <p className="muted">
              Reducir el rol de un miembro reduce a sus agentes en la siguiente
              petición; quitarle el acceso revoca sus agentes en este vault.
            </p>
            {vaultMembers.length ? (
              <table className="stack-table">
                <thead>
                  <tr>
                    <th>Miembro</th>
                    <th>Rol</th>
                    <th>Permisos</th>
                    <th>Cambiar acceso</th>
                  </tr>
                </thead>
                <tbody>
                  {vaultMembers.map((membership) => (
                    <tr key={membership.id}>
                      <td data-label="Miembro">
                        {membership.display_name}
                        <br />
                        <small>{membership.email}</small>
                      </td>
                      <td data-label="Rol">
                        {membership.enabled ? membership.role : "Sin acceso"}
                        {membership.path_prefix ? (
                          <>
                            <br />
                            <code>{membership.path_prefix}</code>
                          </>
                        ) : null}
                      </td>
                      <td data-label="Permisos">
                        <small>
                          {membership.enabled
                            ? membership.permissions.join(" · ") || "—"
                            : "—"}
                        </small>
                      </td>
                      <td data-label="Cambiar acceso">
                        <form action={changeVaultMemberAccess}>
                          <input
                            type="hidden"
                            name="vaultId"
                            value={selected.id}
                          />
                          <input
                            type="hidden"
                            name="userId"
                            value={membership.user_id}
                          />
                          <input type="hidden" name="action" value="access" />
                          <select
                            name="role"
                            defaultValue={membership.role}
                            aria-label={`Rol de ${membership.display_name}`}
                          >
                            {VAULT_ROLES.map((role) => (
                              <option key={role} value={role}>
                                {role}
                              </option>
                            ))}
                          </select>{" "}
                          <button type="submit">Aplicar rol</button>
                        </form>
                        {membership.enabled ? (
                          <form action={changeVaultMemberAccess}>
                            <input
                              type="hidden"
                              name="vaultId"
                              value={selected.id}
                            />
                            <input
                              type="hidden"
                              name="userId"
                              value={membership.user_id}
                            />
                            <input type="hidden" name="action" value="remove" />
                            <ConfirmSubmit
                              label="Quitar acceso"
                              question={`¿Quitar a ${membership.display_name} el acceso a ${selected.name}? Sus agentes en esta base quedan revocados.`}
                              confirmLabel="Sí, quitar"
                            />
                          </form>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="muted">
                Ningún miembro tiene una concesión explícita en este vault.
              </p>
            )}
          </section>
        </>
      ) : null}

      <h2>Credenciales y revocación</h2>
      <div className="card">
        <p className="muted">
          Nunca se devuelven tokens en claro ni sus hashes. Las credenciales que
          exceden el alcance visible se recortan a ese alcance y no se pueden
          revocar aquí.
        </p>
        <table className="stack-table">
          <thead>
            <tr>
              <th>Credencial</th>
              <th>Propietario</th>
              <th>Alcances visibles</th>
              <th>Ciclo de vida</th>
              <th>Acción</th>
            </tr>
          </thead>
          <tbody>
            {[...team.apiCredentials, ...team.principalCredentials].map(
              (credential) => (
                <tr key={credential.id}>
                  <td data-label="Credencial">
                    <span className="badge">{codeLabel(credential.kind)}</span>
                    <br />
                    {credential.label}
                    <br />
                    <code>{short(credential.id)}</code>
                  </td>
                  <td data-label="Propietario">
                    {"principalName" in credential
                      ? credential.principalName
                      : credential.displayName}
                    <br />
                    <code>
                      {short(
                        "principalId" in credential
                          ? credential.principalId
                          : credential.userId,
                      )}
                    </code>
                  </td>
                  <td data-label="Alcances visibles">
                    <small>{scopeLabel(credential.scopes)}</small>
                  </td>
                  <td data-label="Ciclo de vida">
                    {credential.revokedAt ? (
                      <span className="badge">Revocada</span>
                    ) : (
                      <span className="badge">Activa</span>
                    )}
                    <br />
                    <small>
                      {credential.expiresAt
                        ? `expira ${dateTimeLabel(credential.expiresAt)}`
                        : "sin caducidad"}
                    </small>
                    {credential.crossScope ? (
                      <>
                        <br />
                        <small>También sirve en otros espacios</small>
                      </>
                    ) : null}
                  </td>
                  <td data-label="Acción">
                    {!credential.revokedAt && credential.revocable ? (
                      <form action={revokeCredential}>
                        <input
                          type="hidden"
                          name="credentialId"
                          value={credential.id}
                        />
                        <input
                          type="hidden"
                          name="kind"
                          value={credential.kind}
                        />
                        <ConfirmSubmit
                          label={
                            "principalId" in credential
                              ? "Revocar agente"
                              : "Revocar token"
                          }
                          question={`¿Revocar «${credential.label}»? Dejará de funcionar al momento y no se puede deshacer.`}
                          confirmLabel="Sí, revocar"
                        />
                      </form>
                    ) : (
                      <span className="muted">
                        {credential.revokedAt
                          ? "Ya revocada"
                          : "No revocable en este alcance"}
                      </span>
                    )}
                  </td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>

      {selected && home && health && profiles && federation ? (
        <>
          <h2>Gobierno · {selected.name}</h2>
          <div className="grid">
            <section className="card">
              <h3>Revisiones pendientes</h3>
              <p className="metric">{pendingReviews.length}</p>
              {pendingReviews.slice(0, 5).map((review) => (
                <p key={review.id}>
                  <Link href={`/reviews/${review.id}`}>
                    {short(review.id)} · {codeLabel(review.status)}
                  </Link>
                </p>
              ))}
            </section>

            <section className="card">
              <h3>Perfil de conocimiento activo</h3>
              <p className="metric">{profiles.active.version}</p>
              <p>
                {profiles.active.profileId} · {profiles.active.source}
                <br />
                <code>{short(profiles.active.profileHash)}</code>
              </p>
              <Link href={`/admin/profiles?vaultId=${selected.id}`}>
                Ver los perfiles
              </Link>
            </section>

            <section className="card">
              <h3>Nodos conectados</h3>
              <p className="metric">{federation.peers.length}</p>
              <p className="muted">
                Otros nodos AKP que esta base puede consultar.
              </p>
            </section>
          </div>

          <h2>Nodos conectados</h2>
          <section className="card">
            {federation.peers.length ? (
              <table className="stack-table">
                <thead>
                  <tr>
                    <th>Nodo</th>
                    <th>Confianza</th>
                    <th>Conexión</th>
                    <th>Versión y último contacto</th>
                  </tr>
                </thead>
                <tbody>
                  {federation.peers.map((peer) => (
                    <tr key={peer.id}>
                      <td data-label="Nodo">
                        {peer.displayName}
                        <br />
                        <code>{peer.peerKey}</code>
                      </td>
                      <td data-label="Confianza">{peer.trustState}</td>
                      <td data-label="Conexión">{peer.discoveryMode}</td>
                      <td data-label="Versión y último contacto">
                        <code>{short(peer.revision)}</code>
                        <br />
                        <small>{dateTimeLabel(peer.lastSeenAt)}</small>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="muted">No hay nodos conectados.</p>
            )}
          </section>

          <h2>Conectores</h2>
          <section className="card">
            {connectors.length ? (
              <table className="stack-table">
                <thead>
                  <tr>
                    <th>Conector</th>
                    <th>Estado</th>
                    <th>Último punto aplicado</th>
                    <th>Pendientes, perdidos y permisos dudosos</th>
                    <th>Último evento</th>
                  </tr>
                </thead>
                <tbody>
                  {connectors.map((connector) => (
                    <tr key={connector.id}>
                      <td data-label="Conector">
                        {connector.connector_key}
                        <br />
                        <small>{connector.source_system}</small>
                      </td>
                      <td data-label="Estado">{codeLabel(connector.state)}</td>
                      <td data-label="Último punto aplicado">
                        {String(connector.applied_sequence)}
                      </td>
                      <td data-label="Pendientes, perdidos y permisos dudosos">
                        {connector.pending_events} / {connector.gap_events} /{" "}
                        {connector.uncertain_acl_objects}
                      </td>
                      <td data-label="Último evento">
                        {dateTimeLabel(connector.last_event_at)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="muted">Esta base no tiene conectores.</p>
            )}
          </section>

          <h2>Sesiones activas</h2>
          <section className="card">
            {sessions.length ? (
              <table className="stack-table">
                <thead>
                  <tr>
                    <th>Sesión</th>
                    <th>Versión fijada</th>
                    <th>Fijada el</th>
                    <th>Actualizada</th>
                  </tr>
                </thead>
                <tbody>
                  {sessions.map((session) => (
                    <tr key={session.id}>
                      <td data-label="Sesión">
                        <Link href={`/sessions/${session.id}`}>
                          {session.purpose}
                        </Link>
                      </td>
                      <td data-label="Versión fijada">
                        <code>{short(session.revision_set_hash)}</code>
                      </td>
                      <td data-label="Fijada el">
                        {session.pinned_at
                          ? dateTimeLabel(session.pinned_at)
                          : "Sin fijar"}
                      </td>
                      <td data-label="Actualizada">
                        {dateTimeLabel(session.updated_at)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="muted">No hay sesiones activas.</p>
            )}
          </section>

          <h2>Versiones de los índices</h2>
          <section className="card">
            {indexes.length ? (
              <table className="stack-table">
                <thead>
                  <tr>
                    <th>Estado</th>
                    <th>Documentos</th>
                    <th>Palabras</th>
                    <th>Semántico</th>
                    <th>Grafo</th>
                    <th>Contexto</th>
                  </tr>
                </thead>
                <tbody>
                  {indexes.map((index) => (
                    <tr key={index.vault_id}>
                      <td data-label="Estado">{codeLabel(index.status)}</td>
                      <td data-label="Documentos">
                        <code>{short(index.corpus_revision)}</code>
                      </td>
                      <td data-label="Palabras">
                        <code>{short(index.lexical_revision)}</code>
                      </td>
                      <td data-label="Semántico">
                        <code>{short(index.vector_revision)}</code>
                      </td>
                      <td data-label="Grafo">
                        <code>{short(index.graph_revision)}</code>
                      </td>
                      <td data-label="Contexto">
                        <code>{short(index.context_pack_revision)}</code>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="muted">Esta base todavía no está indexada.</p>
            )}
          </section>

          <h2>Hallazgos de los controles de calidad</h2>
          <section className="card">
            {findings.length ? (
              <table className="stack-table">
                <thead>
                  <tr>
                    <th>Gravedad</th>
                    <th>Comprobación</th>
                    <th>Código</th>
                    <th>Hallazgo</th>
                    <th>Visto por última vez</th>
                  </tr>
                </thead>
                <tbody>
                  {findings.map((finding) => (
                    <tr key={finding.id}>
                      <td data-label="Gravedad">
                        {codeLabel(finding.severity)}
                      </td>
                      <td data-label="Comprobación">{finding.detector}</td>
                      <td data-label="Código">
                        <code>{finding.code}</code>
                      </td>
                      <td data-label="Hallazgo">{finding.summary}</td>
                      <td data-label="Visto por última vez">
                        {dateTimeLabel(finding.last_seen_at)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="muted">No hay hallazgos abiertos.</p>
            )}
          </section>
        </>
      ) : (
        <p className="card">No administras ninguna base de conocimiento.</p>
      )}
    </main>
  );
}
