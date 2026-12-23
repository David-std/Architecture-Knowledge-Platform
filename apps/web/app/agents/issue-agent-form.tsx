"use client";
import { t } from "../../lib/i18n";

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
      aria-label={t("Emitir agente")}
    >
      <Field label={t("Sesión de trabajo")}>
        <select name="sessionId" required>
          {sessions.map((session) => (
            <option key={session.id} value={session.id}>
              {session.purpose ?? t`Sesión sin nombre (id ${session.id})`}
              {t(", en")} {session.vaultName}
            </option>
          ))}
        </select>
      </Field>
      <Field
        label={t("Nombre del agente")}
        help={t("Con él aparecerá en la sesión y en los registros.")}
      >
        <input
          name="label"
          maxLength={200}
          placeholder={t("Agente de trabajo")}
        />
      </Field>
      <Field
        label={t("Cuánto tiempo")}
        help={t("Al cumplirse deja de funcionar solo. Puedes revocarlo antes.")}
      >
        <select name="durationMinutes" defaultValue="43200">
          <option value="60">{t("1 hora")}</option>
          <option value="480">{t("8 horas")}</option>
          <option value="1440">{t("1 día")}</option>
          <option value="10080">{t("7 días")}</option>
          <option value="43200">{t("30 días")}</option>
          <option value="129600">{t("3 meses")}</option>
          <option value="525600">{t("1 año")}</option>
        </select>
      </Field>
      <fieldset className="permit-list" aria-describedby="agent-limits">
        <legend>{t("Acciones permitidas")}</legend>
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
        {t(
          "Recibirás un token para dárselo al programa. Se muestra una sola vez.",
        )}
      </p>
      <TechDetails
        summary={t("Códigos de los permisos")}
        items={allowedActions.map((value) => [
          AGENT_ACTION_LABELS[value] ?? value,
          value,
        ])}
      />
      <button type="submit" className="button-primary" disabled={pending}>
        {pending ? t("Emitiendo…") : t("Emitir agente")}
      </button>
      {state.phase === "ISSUED" ? (
        <Notice tone="ok" role="status">
          <p>
            {t("Agente ")}
            <strong>{state.label}</strong>
            {t(" emitido. Copia el token ahora: no se volverá a mostrar.")}
          </p>
          <code data-testid="agent-token">{state.token}</code>
        </Notice>
      ) : null}
      {state.phase === "FAILED" ? (
        <Notice
          tone="critical"
          role="alert"
          title={t("No se pudo emitir el agente")}
        >
          <p>
            {state.actions.length
              ? t`Tu acceso no permite: ${state.actions.map((value) => AGENT_ACTION_LABELS[value] ?? value).join(", ")}. Quita esas acciones y vuelve a intentarlo.`
              : t(
                  "Comprueba que elegiste una sesión y al menos una acción, y que sigues teniendo acceso a la base.",
                )}
          </p>
          <TechDetails
            items={[
              [t("Código"), state.code],
              [t("Permisos rechazados"), state.actions.join(", ")],
            ]}
          />
        </Notice>
      ) : null}
    </form>
  );
}
