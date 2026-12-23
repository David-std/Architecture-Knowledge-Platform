import { t } from "../../lib/i18n";
import Link from "next/link";
import { ConfirmSubmit } from "../components/confirm-submit";
import { Empty, PageHeader, Status } from "../components/ui";
import { akpOptional } from "../../lib/api";
import { dateTimeLabel } from "../../lib/labels";
import { sentenceList } from "../../lib/work-labels";
import { Record, Records } from "../work/records";
import { revokeOwnAgent } from "./actions";
import { Connections, type Connection } from "./connections";
import {
  agentActionPhrase,
  agentExpired,
  type OwnedAgent,
  type OwnedAgentsResponse,
} from "./agent-types";
import { IssueAgentForm } from "./issue-agent-form";

const DESCRIPTION = () =>
  t(
    "Programas que actúan en tu nombre, con los permisos y el plazo que tú les das.",
  );

const abilities = (agent: OwnedAgent) =>
  agent.allowedActions.length
    ? t`Puede ${sentenceList(agent.allowedActions.map(agentActionPhrase))}.`
    : t("No tiene ningún permiso.");

function sessionLink(agent: OwnedAgent) {
  return (
    <Link href={`/sessions/${agent.sessionId}`}>
      {agent.sessionPurpose ?? t("Sesión sin nombre")}
    </Link>
  );
}

export default async function MyAgentsPage() {
  const [owned, connected, vaults] = await Promise.all([
    akpOptional<OwnedAgentsResponse>("/v1/agent-processes"),
    akpOptional<{ connections: Connection[] }>("/v1/connections"),
    akpOptional<{ vaults: Array<{ id: string; name: string }> }>("/v1/vaults"),
  ]);
  const connections = (
    <Connections
      connections={connected?.connections ?? []}
      baseName={(id) =>
        vaults?.vaults.find((vault) => vault.id === id)?.name ??
        t("una base que ya no ves")
      }
    />
  );
  if (!owned) {
    return (
      <main>
        <PageHeader title={t("Mis agentes")} help={DESCRIPTION()} />
        <Empty
          action={
            <Link className="button" href="/getting-started">
              {t("Ver primeros pasos")}
            </Link>
          }
        >
          {t(
            "Tu cuenta no puede emitir agentes en ninguna base de conocimiento. Pide permiso a quien administra el equipo.",
          )}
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
      {t(
        "Un agente trabaja dentro de una sesión y no participas en ninguna. Únete a una o crea una para poder emitirlo.",
      )}
    </p>
  );
  const limits = (
    <ul className="agent-limits">
      <li>{t("Nunca puede hacer más que tú.")}</li>
      <li>{t("Todo lo que hace queda registrado a su nombre y al tuyo.")}</li>
      <li>{t("Si pierdes el acceso, deja de funcionar.")}</li>
      <li>{t("Puedes revocarlo cuando quieras; no se puede deshacer.")}</li>
    </ul>
  );
  const revokedList = revoked.length ? (
    <section className="session-part" aria-labelledby="agents-revoked">
      <h2 id="agents-revoked">
        {t("Agentes revocados (")}
        {revoked.length})
      </h2>
      <table className="stack-table">
        <thead>
          <tr>
            <th>{t("Agente")}</th>
            <th>{t("Sesión")}</th>
            <th className="is-end">{t("Dejó de funcionar")}</th>
          </tr>
        </thead>
        <tbody>
          {revoked.map((agent) => (
            <tr key={agent.id}>
              <td data-label={t("Agente")}>{agent.displayName}</td>
              <td data-label={t("Sesión")}>
                {sessionLink(agent)}
                <span className="cell-note">{agent.vaultName}</span>
              </td>
              <td className="is-end" data-label={t("Dejó de funcionar")}>
                {agent.revokedAt
                  ? dateTimeLabel(agent.revokedAt)
                  : t("No consta")}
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
        title={t("Agentes")}
        items={owned.agents.flatMap((agent): Array<[string, string]> => [
          [agent.displayName, agent.id],
          [t`${agent.displayName}, sesión`, agent.sessionId],
          [t`${agent.displayName}, permisos`, agent.allowedActions.join(", ")],
        ])}
      />
    </Records>
  ) : null;

  if (!active.length)
    return (
      <main>
        <PageHeader title={t("Mis agentes")} help={DESCRIPTION()} />
        {connections}
        <div className="home">
          <div>
            <section className="lead" aria-labelledby="emitir">
              <p className="lead-kind">{t("No tienes agentes activos")}</p>
              <h2 id="emitir">{t("Agente para una sesión concreta")}</h2>
              {issue}
            </section>
            {revokedList}
          </div>
          <aside className="home-side" aria-label={t("Límites de un agente")}>
            <section aria-labelledby="agent-rules">
              <h2 id="agent-rules">{t("Lo que debes saber")}</h2>
              {limits}
            </section>
          </aside>
        </div>
        {records}
      </main>
    );

  return (
    <main>
      <PageHeader title={t("Mis agentes")} help={DESCRIPTION()} />
      {connections}
      <div className="home agents">
        <div>
          <section aria-labelledby="agents-active">
            <h2 id="agents-active">
              {t("Agentes activos (")}
              {active.length})
            </h2>
            <table className="stack-table">
              <thead>
                <tr>
                  <th>{t("Agente")}</th>
                  <th>{t("Qué puede hacer")}</th>
                  <th className="is-end">{t("Funciona hasta")}</th>
                  <th>
                    <span className="visually-hidden">{t("Acción")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {active.map((agent) => {
                  const expired = agentExpired(agent, Date.now());
                  return (
                    <tr key={agent.id}>
                      <td data-label={t("Agente")}>
                        <strong>{agent.displayName}</strong>
                        <span className="cell-note">
                          {sessionLink(agent)}
                          <br />
                          {agent.vaultName}
                        </span>
                      </td>
                      <td data-label={t("Qué puede hacer")}>
                        {abilities(agent)}
                      </td>
                      <td className="is-end" data-label={t("Funciona hasta")}>
                        {agent.expiresAt
                          ? dateTimeLabel(agent.expiresAt)
                          : t("Sin fecha registrada")}
                        <Status tone={expired ? "quiet" : "ok"}>
                          {expired ? t("Caducado") : t("Activo")}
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
                            label={t("Revocar")}
                            question={t`¿Revocar «${agent.displayName}»? Dejará de funcionar al momento y no se puede deshacer.`}
                            confirmLabel={t("Sí, revocar")}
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
        <aside className="home-side" aria-label={t("Emitir un agente")}>
          <section aria-labelledby="emitir">
            <h2 id="emitir">{t("Agente para una sesión concreta")}</h2>
            {issue}
          </section>
          <section aria-labelledby="agent-rules">
            <h2 id="agent-rules">{t("Lo que debes saber")}</h2>
            {limits}
          </section>
        </aside>
      </div>
      {records}
    </main>
  );
}
