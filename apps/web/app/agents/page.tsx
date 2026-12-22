import { akpOptional } from "../../lib/api";
import { revokeOwnAgent } from "./actions";
import { AGENT_ACTION_LABELS, type OwnedAgentsResponse } from "./agent-types";
import { IssueAgentForm } from "./issue-agent-form";
import { ConfirmSubmit } from "../components/confirm-submit";
import { dateTimeLabel } from "../../lib/labels";

function short(value: string | null | undefined): string {
  return value ? value.slice(0, 12) : "—";
}

export default async function MyAgentsPage() {
  const owned = await akpOptional<OwnedAgentsResponse>("/v1/agent-processes");
  if (!owned) {
    return (
      <main>
        <h1>Mis agentes</h1>
        <div className="card">
          Tu cuenta no puede emitir agentes en ningún vault.
        </div>
      </main>
    );
  }
  const active = owned.agents.filter((agent) => agent.state === "ACTIVE");
  const revoked = owned.agents.filter((agent) => agent.state !== "ACTIVE");
  return (
    <main>
      <p className="muted">Agentes que has emitido y que actúan en tu nombre</p>
      <h1>Mis agentes</h1>
      <p className="muted">
        Cada agente queda a tu nombre: sus reclamaciones, traspasos, propuestas
        y registros de auditoría nombran al agente y a ti. Un agente nunca puede
        hacer más que tú en el vault y deja de funcionar si pierdes el acceso.
      </p>

      <h2>Emitir un agente</h2>
      {owned.sessions.length ? (
        <IssueAgentForm
          sessions={owned.sessions}
          allowedActions={owned.allowedActions}
          defaultActions={owned.defaultActions}
        />
      ) : (
        <p className="card">
          Únete a una sesión de trabajo (o crea una) para emitir un agente en
          ella.
        </p>
      )}

      <h2>Agentes activos ({active.length})</h2>
      <section className="card">
        {active.length ? (
          <table>
            <thead>
              <tr>
                <th>Agente</th>
                <th>Sesión / vault</th>
                <th>Acciones</th>
                <th>Expira</th>
                <th>Acción</th>
              </tr>
            </thead>
            <tbody>
              {active.map((agent) => (
                <tr key={agent.id}>
                  <td>
                    {agent.displayName}
                    <br />
                    <code>{short(agent.id)}</code>
                  </td>
                  <td>
                    {agent.sessionPurpose ?? short(agent.sessionId)}
                    <br />
                    <small>{agent.vaultName}</small>
                  </td>
                  <td>
                    <small>
                      {agent.allowedActions
                        .map((action) => AGENT_ACTION_LABELS[action] ?? action)
                        .join(" · ")}
                    </small>
                  </td>
                  <td>
                    <small>{dateTimeLabel(agent.expiresAt)}</small>
                  </td>
                  <td>
                    <form action={revokeOwnAgent}>
                      <input
                        type="hidden"
                        name="principalId"
                        value={agent.id}
                      />
                      <ConfirmSubmit
                        label="Revocar"
                        question="¿Revocar este agente? Dejará de funcionar al momento y no se puede deshacer."
                        confirmLabel="Sí, revocar"
                      />
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">No tienes agentes activos.</p>
        )}
      </section>

      {revoked.length ? (
        <>
          <h2>Agentes revocados ({revoked.length})</h2>
          <section className="card">
            <table>
              <thead>
                <tr>
                  <th>Agente</th>
                  <th>Vault</th>
                  <th>Revocado</th>
                </tr>
              </thead>
              <tbody>
                {revoked.map((agent) => (
                  <tr key={agent.id}>
                    <td>
                      {agent.displayName}
                      <br />
                      <code>{short(agent.id)}</code>
                    </td>
                    <td>{agent.vaultName}</td>
                    <td>
                      <small>{agent.revokedAt ?? "—"}</small>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      ) : null}
    </main>
  );
}
