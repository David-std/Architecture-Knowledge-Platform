import { t } from "../../lib/i18n";
import Link from "next/link";
import { ConfirmSubmit } from "../components/confirm-submit";
import { Drawer } from "../components/drawer";
import { Empty, PageHeader, Section } from "../components/ui";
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
  const revokedList = revoked.length ? (
    <details className="tech">
      <summary>
        {t("Agentes revocados (")}
        {revoked.length})
      </summary>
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
    </details>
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

  return (
    <main>
      <PageHeader title={t("Mis agentes")} help={DESCRIPTION()} />
      {connections}
      <Section
        id="agents-active"
        title={t("Agentes de una sesión")}
        help={t(
          "Para un programa que solo trabaja en una sesión: recibe un token que se muestra una vez.",
        )}
        action={
          owned.sessions.length ? (
            <Drawer label={t("Emitir un agente")} icon="add" className="button">
              <IssueAgentForm
                sessions={owned.sessions}
                allowedActions={owned.allowedActions}
                defaultActions={owned.defaultActions}
              />
            </Drawer>
          ) : null
        }
      >
        {active.length ? (
          <table className="data">
            <thead>
              <tr>
                <th>{t("Agente")}</th>
                <th>{t("Qué puede hacer")}</th>
                <th>{t("Funciona hasta")}</th>
                <th>
                  <span className="visually-hidden">{t("Acción")}</span>
                </th>
              </tr>
            </thead>
            {active.map((agent) => {
              const expired = agentExpired(agent, Date.now());
              return (
                <tbody key={agent.id} className="item">
                  <tr>
                    <td className="item-name">
                      <strong>{agent.displayName}</strong>
                      <small>
                        {sessionLink(agent)}, {agent.vaultName}
                      </small>
                    </td>
                    <td data-label={t("Qué puede hacer")}>
                      {abilities(agent)}
                    </td>
                    <td data-label={t("Funciona hasta")}>
                      {agent.expiresAt
                        ? dateTimeLabel(agent.expiresAt)
                        : t("Sin fecha registrada")}
                      <small>{expired ? t("Caducado") : t("Activo")}</small>
                    </td>
                    <td className="item-end">
                      <div>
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
                      </div>
                    </td>
                  </tr>
                </tbody>
              );
            })}
          </table>
        ) : (
          <Empty>
            {owned.sessions.length
              ? t("No tienes ninguno activo.")
              : t("Hace falta participar en una sesión de trabajo.")}
          </Empty>
        )}
        {revokedList}
      </Section>
      {records}
    </main>
  );
}
