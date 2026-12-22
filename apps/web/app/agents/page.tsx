import Link from "next/link";
import { ConfirmSubmit } from "../components/confirm-submit";
import {
  Empty,
  PageHeader,
  Row,
  Rows,
  Section,
  Status,
  TechDetails,
} from "../components/ui";
import { akpOptional } from "../../lib/api";
import { dateTimeLabel } from "../../lib/labels";
import { sentenceList } from "../../lib/work-labels";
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

function identifiers(agent: OwnedAgent): Array<[string, string]> {
  return [
    ["Agente", agent.id],
    ["Sesión", agent.sessionId],
    ["Permisos", agent.allowedActions.join(", ")],
  ];
}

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
  return (
    <main>
      <PageHeader
        title="Mis agentes"
        description={DESCRIPTION}
        actions={
          owned.sessions.length ? (
            <a className="button" href="#emitir">
              Emitir un agente
            </a>
          ) : null
        }
      />

      <Section
        id="agents-active"
        title={`Agentes activos (${active.length})`}
        description="Todo lo que hacen queda registrado a nombre del agente y al tuyo. Si pierdes el acceso, dejan de funcionar."
      >
        {active.length ? (
          <Rows>
            {active.map((agent) => {
              const expired = agentExpired(agent, Date.now());
              return (
                <Row
                  key={agent.id}
                  title={agent.displayName}
                  status={
                    <Status tone={expired ? "quiet" : "ok"}>
                      {expired ? "Caducado" : "Activo"}
                    </Status>
                  }
                  summary={abilities(agent)}
                  meta={[
                    agent.expiresAt
                      ? `${expired ? "Caducó" : "Funciona hasta"} el ${dateTimeLabel(agent.expiresAt)}`
                      : "Sin fecha de caducidad registrada",
                    sessionLink(agent),
                    agent.vaultName,
                  ]}
                  detail={<TechDetails items={identifiers(agent)} />}
                  action={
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
                  }
                />
              );
            })}
          </Rows>
        ) : (
          <Empty>
            No tienes agentes activos.
            {owned.sessions.length ? " Puedes emitir uno aquí debajo." : ""}
          </Empty>
        )}
      </Section>

      <Section
        id="emitir"
        title="Emitir un agente"
        description="Recibirás un token para dárselo al programa. Se muestra una sola vez."
      >
        {owned.sessions.length ? (
          <IssueAgentForm
            sessions={owned.sessions}
            allowedActions={owned.allowedActions}
            defaultActions={owned.defaultActions}
          />
        ) : (
          <Empty>
            Un agente trabaja dentro de una sesión y no participas en ninguna.
            Únete a una o crea una para poder emitirlo.
          </Empty>
        )}
      </Section>

      {revoked.length ? (
        <Section
          id="agents-revoked"
          title={`Agentes revocados (${revoked.length})`}
        >
          <Rows>
            {revoked.map((agent) => (
              <Row
                key={agent.id}
                title={agent.displayName}
                status={<Status tone="quiet">Revocado</Status>}
                meta={[
                  agent.revokedAt
                    ? `Dejó de funcionar el ${dateTimeLabel(agent.revokedAt)}`
                    : "No consta cuándo se revocó",
                  sessionLink(agent),
                  agent.vaultName,
                ]}
                detail={<TechDetails items={identifiers(agent)} />}
              />
            ))}
          </Rows>
        </Section>
      ) : null}
    </main>
  );
}
