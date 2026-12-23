"use client";

import { useState } from "react";
import { useFormStatus } from "react-dom";
import { t } from "../../lib/i18n";
import { AGENT_ACTION_LABELS } from "../agents/agent-types";
import { Field } from "../components/field";
import { Icon } from "../components/icons";
import { decideConnection } from "./actions";

function Buttons({ blocked }: { blocked: boolean }) {
  const { pending } = useFormStatus();
  return (
    <span className="actions">
      <button
        type="submit"
        name="decision"
        value="approve"
        className="button-primary"
        disabled={pending || blocked}
      >
        {pending ? t("Un momento…") : t("Conectar")}
      </button>
      <button type="submit" name="decision" value="deny" disabled={pending}>
        {t("No he sido yo")}
      </button>
    </span>
  );
}

export function ApproveForm({
  code,
  personal,
  actions,
  defaultActions,
  defaultDays,
  bases,
}: {
  code: string;
  personal: boolean;
  actions: string[];
  defaultActions: string[];
  defaultDays: number;
  bases: Array<{ id: string; name: string }>;
}) {
  const [reach, setReach] = useState("all");
  const [chosen, setChosen] = useState<string[]>([]);
  const [allowed, setAllowed] = useState(defaultActions);
  const [adjusting, setAdjusting] = useState(false);
  const toggle = (list: string[], value: string) =>
    list.includes(value)
      ? list.filter((entry) => entry !== value)
      : [...list, value];
  return (
    <form action={decideConnection} className="work-form connect-form">
      <input type="hidden" name="code" value={code} />
      <Buttons
        blocked={
          !personal && (!allowed.length || (reach === "some" && !chosen.length))
        }
      />
      <section className="setup-other">
        <button
          type="button"
          aria-expanded={adjusting}
          aria-controls="connect-options"
          onClick={() => setAdjusting(!adjusting)}
        >
          <span>
            <strong>{t("Ajustar")}</strong>
            <span>
              {personal
                ? t("Cuánto dura")
                : t("Qué podrá hacer, a qué bases llega y cuánto dura")}
            </span>
          </span>
          <Icon name="next" />
        </button>
        <div
          id="connect-options"
          className={personal ? undefined : "agent-options"}
          hidden={!adjusting}
        >
          <Field
            label={t("Cuánto tiempo sin usarla")}
            help={t(
              "Cada uso vuelve a empezar la cuenta. Puedes revocarla cuando quieras y deja de funcionar al momento.",
            )}
          >
            <select name="lifetimeDays" defaultValue={String(defaultDays)}>
              <option value="1">{t("1 día")}</option>
              <option value="7">{t("7 días")}</option>
              <option value="30">{t("30 días")}</option>
              <option value="90">{t("3 meses")}</option>
              <option value="365">{t("1 año")}</option>
            </select>
          </Field>
          {personal ? null : (
            <>
              <Field label={t("A qué bases llega")}>
                <select
                  name="reach"
                  value={reach}
                  onChange={(event) => setReach(event.target.value)}
                >
                  <option value="all">
                    {t("Todas las mías, también las que tenga después")}
                  </option>
                  <option value="some">{t("Solo las que elija")}</option>
                </select>
              </Field>
              {reach === "some" ? (
                <fieldset>
                  <legend>{t("Bases de conocimiento")}</legend>
                  {bases.map((base) => (
                    <label key={base.id}>
                      <input
                        type="checkbox"
                        name="vaultId"
                        value={base.id}
                        checked={chosen.includes(base.id)}
                        onChange={() => setChosen(toggle(chosen, base.id))}
                      />
                      {base.name}
                    </label>
                  ))}
                </fieldset>
              ) : null}
              <fieldset className="permit-list">
                <legend>{t("Qué podrá hacer")}</legend>
                {actions.map((value) => (
                  <label key={value}>
                    <input
                      type="checkbox"
                      name="actions"
                      value={value}
                      checked={allowed.includes(value)}
                      onChange={() => setAllowed(toggle(allowed, value))}
                    />
                    {AGENT_ACTION_LABELS[value] ?? value}
                  </label>
                ))}
              </fieldset>
            </>
          )}
        </div>
      </section>
    </form>
  );
}
