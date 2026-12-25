"use client";

import { useState } from "react";
import { t } from "../../../lib/i18n";
import { DECISION_LABELS, type Decision } from "../../../lib/team-policies";
import { Field } from "../../components/field";
import { saveTeamPolicy } from "./actions";

/** A rule for one agent: which one, about what, and what it may do. */
export function ExceptionForm({
  spaceId,
  vaultId,
  agents,
  actions,
}: {
  spaceId: string;
  vaultId: string;
  agents: ReadonlyArray<{ id: string; displayName: string }>;
  actions: ReadonlyArray<{
    action: string;
    scope: string;
    label: string;
    decisions: readonly Decision[];
  }>;
}) {
  const [chosen, setChosen] = useState(actions[0]!);
  return (
    <form action={saveTeamPolicy} className="work-form">
      <input type="hidden" name="spaceId" value={spaceId} />
      <input type="hidden" name="vaultId" value={vaultId} />
      <input type="hidden" name="scope" value={chosen.scope} />
      <Field label={t("Agente")}>
        <select name="agentPrincipalId" required defaultValue="">
          <option value="" disabled>
            {t("Elige un agente")}
          </option>
          {agents.map((agent) => (
            <option key={agent.id} value={agent.id}>
              {agent.displayName}
            </option>
          ))}
        </select>
      </Field>
      <Field label={t("Acción")}>
        <select
          name="action"
          value={chosen.action}
          onChange={(event) =>
            setChosen(
              actions.find(
                ({ action }) => action === event.currentTarget.value,
              ) ?? chosen,
            )
          }
        >
          {actions.map(({ action, label }) => (
            <option key={action} value={action}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      <Field label={t("Decisión")}>
        <select key={chosen.action} name="decision">
          {chosen.decisions.map((decision) => (
            <option key={decision} value={decision}>
              {DECISION_LABELS[decision]}
            </option>
          ))}
        </select>
      </Field>
      <button type="submit" className="button-primary">
        {t("Guardar")}
      </button>
    </form>
  );
}
