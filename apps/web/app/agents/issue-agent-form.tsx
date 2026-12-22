"use client";

import { useActionState } from "react";
import { issueAgent } from "./actions";
import { Notice, TechDetails } from "../components/ui";
import {
  AGENT_ACTION_LABELS,
  type IssuableSession,
  type IssueAgentState,
} from "./agent-types";

const INITIAL_STATE: IssueAgentState = { phase: "IDLE" };

export function IssueAgentForm({
  sessions,
  allowedActions,
  defaultActions,
}: {
  sessions: IssuableSession[];
  allowedActions: string[];
  defaultActions: string[];
}) {
  const [state, action, pending] = useActionState(issueAgent, INITIAL_STATE);
  return (
    <form action={action} className="work-form" aria-label="Emitir agente">
      <label>
        Sesión de trabajo
        <select name="sessionId" required>
          {sessions.map((session) => (
            <option key={session.id} value={session.id}>
              {session.purpose ?? `Sesión sin nombre (id ${session.id})`}, en{" "}
              {session.vaultName}
            </option>
          ))}
        </select>
      </label>
      <label>
        Nombre del agente
        <input
          name="label"
          maxLength={200}
          placeholder="Agente de trabajo"
          aria-describedby="agent-name-hint"
        />
      </label>
      <p className="work-hint" id="agent-name-hint">
        Es el nombre con el que aparecerá en la sesión y en los registros.
      </p>
      <label>
        Duración (minutos)
        <input
          name="durationMinutes"
          type="number"
          min={5}
          max={720}
          defaultValue={240}
          aria-describedby="agent-time-hint"
        />
      </label>
      <p className="work-hint" id="agent-time-hint">
        De 5 minutos a 12 horas (720). Después deja de funcionar solo.
      </p>
      <fieldset aria-describedby="agent-limits">
        <legend>Acciones permitidas</legend>
        {allowedActions.map((value) => (
          <label key={value}>
            <input
              type="checkbox"
              name="allowedActions"
              value={value}
              defaultChecked={defaultActions.includes(value)}
            />
            {AGENT_ACTION_LABELS[value] ?? value}
          </label>
        ))}
      </fieldset>
      <p className="work-hint" id="agent-limits">
        Marques lo que marques, nunca podrá hacer más que tú en la base, y solo
        actúa dentro de esta sesión.
      </p>
      <TechDetails
        summary="Códigos de los permisos"
        items={allowedActions.map((value) => [
          AGENT_ACTION_LABELS[value] ?? value,
          value,
        ])}
      />
      <button type="submit" className="button-primary" disabled={pending}>
        {pending ? "Emitiendo…" : "Emitir agente"}
      </button>
      {state.phase === "ISSUED" ? (
        <Notice tone="ok" role="status">
          <p>
            Agente <strong>{state.label}</strong> emitido. Copia el token ahora:
            no se volverá a mostrar.
          </p>
          <code data-testid="agent-token">{state.token}</code>
        </Notice>
      ) : null}
      {state.phase === "FAILED" ? (
        <Notice
          tone="critical"
          role="alert"
          title="No se pudo emitir el agente"
        >
          <p>
            {state.actions.length
              ? `Tu acceso no permite: ${state.actions.map((value) => AGENT_ACTION_LABELS[value] ?? value).join(", ")}. Quita esas acciones y vuelve a intentarlo.`
              : "Comprueba que elegiste una sesión y al menos una acción, y que sigues teniendo acceso a la base."}
          </p>
          <TechDetails
            items={[
              ["Código", state.code],
              ["Permisos rechazados", state.actions.join(", ")],
            ]}
          />
        </Notice>
      ) : null}
    </form>
  );
}
