"use client";

import { Field } from "../components/field";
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
    <form
      action={action}
      className="work-form agent-form"
      aria-label="Emitir agente"
    >
      <Field label="Sesión de trabajo">
        <select name="sessionId" required>
          {sessions.map((session) => (
            <option key={session.id} value={session.id}>
              {session.purpose ?? `Sesión sin nombre (id ${session.id})`}, en{" "}
              {session.vaultName}
            </option>
          ))}
        </select>
      </Field>
      <Field
        label="Nombre del agente"
        help="Con él aparecerá en la sesión y en los registros."
      >
        <input name="label" maxLength={200} placeholder="Agente de trabajo" />
      </Field>
      <Field
        label="Cuánto tiempo"
        help="Al cumplirse deja de funcionar solo. Puedes revocarlo antes."
      >
        <select name="durationMinutes" defaultValue="240">
          <option value="30">30 minutos</option>
          <option value="60">1 hora</option>
          <option value="120">2 horas</option>
          <option value="240">4 horas</option>
          <option value="480">8 horas</option>
          <option value="720">12 horas</option>
        </select>
      </Field>
      <fieldset className="permit-list" aria-describedby="agent-limits">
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
        Recibirás un token para dárselo al programa. Se muestra una sola vez.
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
