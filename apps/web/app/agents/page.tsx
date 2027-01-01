import { NoBase } from "../components/no-base";
import { t } from "../../lib/i18n";
import { headers } from "next/headers";
import Link from "next/link";
import { assistants, reachOf } from "../../lib/assistants";
import { consoleAddress } from "../../lib/pass-through";
import { Scene } from "../components/artwork-cover";
import { Help } from "../components/help";
import { AssistantChooser } from "./chooser";
import { ConfirmSubmit } from "../components/confirm-submit";
import { Drawer } from "../components/drawer";
import { Empty, Notice, PageHeader, Section } from "../components/ui";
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

export default async function MyAgentsPage({
  searchParams,
}: {
  searchParams: Promise<{ result?: string }>;
}) {
  const { result } = await searchParams;
  const [asked, owned, connected, vaults] = await Promise.all([
    headers(),
    akpOptional<OwnedAgentsResponse>("/v1/agent-processes"),
    akpOptional<{ connections: Connection[]; actions: string[] }>(
      "/v1/connections",
    ),
    akpOptional<{ vaults: Array<{ id: string; name: string }> }>("/v1/vaults"),
  ]);
  const connections = (
    <Connections
      saved={result ?? ""}
      notice={
        result === "SAVED" ? (
          <Notice tone="ok" role="status">
            <p>{t("Permisos guardados. Valen desde ahora.")}</p>
          </Notice>
        ) : result === "NOTHING_CHOSEN" ? (
          <Notice tone="attention" role="alert">
            <p>
              {t(
                "No se cambió nada: deja al menos un permiso. Para que no pueda hacer nada, desconéctala.",
              )}
            </p>
          </Notice>
        ) : null
      }
      connections={connected?.connections ?? []}
      actions={connected?.actions ?? []}
      baseName={(id) =>
        vaults?.vaults.find((vault) => vault.id === id)?.name ??
        t("una base que ya no ves")
      }
    />
  );
  const address = consoleAddress(asked);
  const reach = reachOf(address);
  const connect = (
    <aside className="connect" id="conectar" aria-labelledby="connect-title">
      <Scene name="workshop" />
      <div className="connect-body">
        <div className="with-help">
          <h2 id="connect-title">{t("Conectar un asistente")}</h2>
          <Help about={t("esta parte")}>
            {t(
              "Tu asistente trabajará en AKP como un agente tuyo: lee, propone y añade fuentes, y nunca puede más que tú. Lo apruebas una vez y lo desconectas cuando quieras.",
            )}
            {reach === "INTERNET"
              ? null
              : ` ${
                  reach === "COMPUTER"
                    ? t(
                        "La dirección de ahora solo funciona en esta computadora.",
                      )
                    : t("La dirección de ahora solo funciona en tu red.")
                }`}
          </Help>
        </div>
        <AssistantChooser
          assistants={assistants(address)}
          published={reach === "INTERNET"}
          detected={
            /windows/iu.test(asked.get("user-agent") ?? "") ? "windows" : "unix"
          }
          known={(connected?.connections ?? []).map(({ id }) => id)}
        />
        <form action="/conectar" className="connect-with-code">
          <label htmlFor="connect-code">
            {t("¿La aplicación te enseña un código?")}
          </label>
          <span>
            <input
              id="connect-code"
              name="codigo"
              required
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={12}
              placeholder="BCDF-GHJK"
            />
            <button type="submit">{t("Seguir")}</button>
          </span>
        </form>
      </div>
    </aside>
  );
  if (!owned) {
    return (
      <main>
        <PageHeader title={t("Mis agentes")} help={DESCRIPTION()} />
        <NoBase scene="workshop" />
      </main>
    );
  }
  const active = owned.agents.filter((agent) => agent.state === "ACTIVE");
  const revoked = owned.agents.filter((agent) => agent.state !== "ACTIVE");
  const revokedList = revoked.length ? (
    <details className="tech" open>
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
      <div className="agents-page">
        <div>
          {connections}
          <Section
            id="agents-active"
            title={t("Agentes de una sesión")}
            help={t(
              "Para un programa que solo trabaja en una sesión: recibe un token que se muestra una vez.",
            )}
            action={
              owned.sessions.length ? (
                <Drawer
                  label={t("Emitir un agente")}
                  icon="add"
                  className="button"
                >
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
        </div>
        {connect}
      </div>
    </main>
  );
}
