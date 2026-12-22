import Link from "next/link";
import { ConfirmSubmit } from "../components/confirm-submit";
import { Empty, PageHeader, Status } from "../components/ui";
import { akpOptional } from "../../lib/api";
import { dateTimeLabel } from "../../lib/labels";
import { sentenceList } from "../../lib/work-labels";
import { Record, Records } from "../work/records";
import { revokeOwnAgent } from "./actions";
import {
  agentActionPhrase,
  agentExpired,
  type OwnedAgent,
  type OwnedAgentsResponse,
} from "./agent-types";
import { IssueAgentForm } from "./issue-agent-form";

const DESCRIPTION =
  "Programas que actúan en tu nombre dentro de una sesión, con los permisos y el plazo que tú les das.";

const abilities = (agent: OwnedAgent) =>
  agent.allowedActions.length
    ? `Puede ${sentenceList(agent.allowedActions.map(agentActionPhrase))}.`
    : "No tiene ningún permiso.";

function sessionLink(agent: OwnedAgent) {
  return (
    <Link href={`/sessions/${agent.sessionId}`}>
      {agent.sessionPurpose ?? "Sesión sin nombre"}
    </Link>
  );
}

export default async function MyAgentsPage() {
  const owned = await akpOptional<OwnedAgentsResponse>("/v1/agent-processes");
  if (!owned) {
    return (
      <main>
        <PageHeader title="Mis agentes" description={DESCRIPTION} />
        <Empty
          action={
            <Link className="button" href="/getting-started">
              Ver primeros pasos
            </Link>
          }
        >
          Tu cuenta no puede emitir agentes en ninguna base de conocimiento.
          Pide permiso a quien administra el equipo.
        </Empty>
      </main>
    );
  }
  const active = owned.agents.filter((agent) => agent.state === "ACTIVE");
  const revoked = owned.agents.filter((agent) => agent.state !== "ACTIVE");
  const issue = owned.sessions.length ? (
    <IssueAgentForm
      sessions={owned.sessions}
      allowedActions={owned.allowedActions}
      defaultActions={owned.defaultActions}
    />
  ) : (
    <p className="side-note">
      Un agente trabaja dentro de una sesión y no participas en ninguna. Únete a
      una o crea una para poder emitirlo.
    </p>
  );
  const limits = (
    <ul className="agent-limits">
      <li>Nunca puede hacer más que tú, y solo actúa dentro de su sesión.</li>
      <li>Todo lo que hace queda registrado a su nombre y al tuyo.</li>
      <li>Si pierdes el acceso, deja de funcionar.</li>
      <li>Puedes revocarlo cuando quieras; no se puede deshacer.</li>
    </ul>
  );
  const revokedList = revoked.length ? (
    <section className="session-part" aria-labelledby="agents-revoked">
      <h2 id="agents-revoked">Agentes revocados ({revoked.length})</h2>
      <table className="stack-table">
        <thead>
          <tr>
            <th>Agente</th>
            <th>Sesión</th>
            <th className="is-end">Dejó de funcionar</th>
          </tr>
        </thead>
        <tbody>
          {revoked.map((agent) => (
            <tr key={agent.id}>
              <td data-label="Agente">{agent.displayName}</td>
              <td data-label="Sesión">
                {sessionLink(agent)}
                <span className="cell-note">{agent.vaultName}</span>
              </td>
              <td className="is-end" data-label="Dejó de funcionar">
                {agent.revokedAt ? dateTimeLabel(agent.revokedAt) : "No consta"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  ) : null;
  const records = owned.agents.length ? (
    <Records>
      <Record
        title="Agentes"
        items={owned.agents.flatMap((agent): Array<[string, string]> => [
          [agent.displayName, agent.id],
          [`${agent.displayName}, sesión`, agent.sessionId],
          [`${agent.displayName}, permisos`, agent.allowedActions.join(", ")],
        ])}
      />
    </Records>
  ) : null;

  if (!active.length)
    return (
      <main>
        <PageHeader title="Mis agentes" description={DESCRIPTION} />
        <div className="home">
          <div>
            <section className="lead" aria-labelledby="emitir">
              <p className="lead-kind">No tienes agentes activos</p>
              <h2 id="emitir">Emitir un agente</h2>
              {issue}
            </section>
            {revokedList}
          </div>
          <aside className="home-side" aria-label="Límites de un agente">
            <section aria-labelledby="agent-rules">
              <h2 id="agent-rules">Lo que debes saber</h2>
              {limits}
            </section>
          </aside>
        </div>
        {records}
      </main>
    );

  return (
    <main>
      <PageHeader title="Mis agentes" description={DESCRIPTION} />
      <div className="home agents">
        <div>
          <section aria-labelledby="agents-active">
            <h2 id="agents-active">Agentes activos ({active.length})</h2>
            <table className="stack-table">
              <thead>
                <tr>
                  <th>Agente</th>
                  <th>Qué puede hacer</th>
                  <th className="is-end">Funciona hasta</th>
                  <th>
                    <span className="visually-hidden">Acción</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {active.map((agent) => {
                  const expired = agentExpired(agent, Date.now());
                  return (
                    <tr key={agent.id}>
                      <td data-label="Agente">
                        <strong>{agent.displayName}</strong>
                        <span className="cell-note">
                          {sessionLink(agent)}
                          <br />
                          {agent.vaultName}
                        </span>
                      </td>
                      <td data-label="Qué puede hacer">{abilities(agent)}</td>
                      <td className="is-end" data-label="Funciona hasta">
                        {agent.expiresAt
                          ? dateTimeLabel(agent.expiresAt)
                          : "Sin fecha registrada"}
                        <Status tone={expired ? "quiet" : "ok"}>
                          {expired ? "Caducado" : "Activo"}
                        </Status>
                      </td>
                      <td className="is-end">
                        <form action={revokeOwnAgent}>
                          <input
                            type="hidden"
                            name="principalId"
                            value={agent.id}
                          />
                          <ConfirmSubmit
                            label="Revocar"
                            question={`¿Revocar «${agent.displayName}»? Dejará de funcionar al momento y no se puede deshacer.`}
                            confirmLabel="Sí, revocar"
                          />
                        </form>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
          {revokedList}
        </div>
        <aside className="home-side" aria-label="Emitir un agente">
          <section aria-labelledby="emitir">
            <h2 id="emitir">Emitir un agente</h2>
            {issue}
          </section>
          <section aria-labelledby="agent-rules">
            <h2 id="agent-rules">Lo que debes saber</h2>
            {limits}
          </section>
        </aside>
      </div>
      {records}
    </main>
  );
}
