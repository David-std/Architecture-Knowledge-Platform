"use client";

import { useActionState } from "react";
import { issueAgent } from "./actions";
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
    <form action={action} className="card" aria-label="Emitir agente">
      <label>
        Sesión de trabajo
        <select name="sessionId" required>
          {sessions.map((session) => (
            <option key={session.id} value={session.id}>
              {session.purpose ?? session.id.slice(0, 12)} · {session.vaultName}
            </option>
          ))}
        </select>
      </label>
      <label>
        Nombre del agente
        <input name="label" maxLength={200} placeholder="Agente de trabajo" />
      </label>
      <label>
        Duración (minutos)
        <input
          name="durationMinutes"
          type="number"
          min={5}
          max={720}
          defaultValue={240}
        />
      </label>
      <fieldset>
        <legend>Acciones permitidas</legend>
        {allowedActions.map((value) => (
          <label key={value}>
            <input
              type="checkbox"
              name="allowedActions"
              value={value}
              defaultChecked={defaultActions.includes(value)}
            />{" "}
            {AGENT_ACTION_LABELS[value] ?? value} <code>{value}</code>
          </label>
        ))}
      </fieldset>
      <button type="submit" disabled={pending}>
        {pending ? "Emitiendo…" : "Emitir agente"}
      </button>
      {state.phase === "ISSUED" ? (
        <div role="status" className="card">
          <p>
            Agente <strong>{state.label}</strong> emitido. Copia el token ahora:
            no se volverá a mostrar.
          </p>
          <code data-testid="agent-token">{state.token}</code>
        </div>
      ) : null}
      {state.phase === "FAILED" ? (
        <p role="alert">
          No se pudo emitir el agente: <code>{state.code}</code>
          {state.actions.length
            ? ` (tu acceso no permite: ${state.actions.join(", ")})`
            : null}
        </p>
      ) : null}
    </form>
  );
}
