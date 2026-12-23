"use client";

import { useActionState, useState } from "react";
import { t } from "../../../lib/i18n";
import { dateTimeLabel, roleLabel } from "../../../lib/labels";
import { ROLE_EFFECT, VAULT_ROLES } from "../../../lib/roles";
import { CopyValue } from "../../components/copy-value";
import { Field } from "../../components/field";
import { Notice } from "../../components/ui";
import { invitePerson, type InviteState } from "./invite-actions";

type Space = { id: string; name: string };
type Base = { id: string; name: string; space_id: string; visibility: string };

export function InviteForm({
  spaces,
  bases,
}: {
  spaces: Space[];
  bases: Base[];
}) {
  const [state, action, pending] = useActionState<InviteState, FormData>(
    invitePerson,
    { phase: "IDLE" },
  );
  const [spaceId, setSpaceId] = useState(spaces[0]?.id ?? "");
  const [role, setRole] = useState<(typeof VAULT_ROLES)[number]>("CONTRIBUTOR");
  const inSpace = bases.filter((base) => base.space_id === spaceId);
  const closed = inSpace.filter((base) => base.visibility === "PRIVATE");

  if (state.phase === "INVITED")
    return (
      <div className="invite-done">
        <Notice tone="ok" role="status" title={t`Enlace para ${state.email}`}>
          <p>
            {t(
              "Cópialo y envíaselo. Sirve una sola vez y no se volverá a mostrar.",
            )}
          </p>
          <CopyValue
            label={t("el enlace de invitación")}
            // After the #, so that no server on the way writes it down.
            value={`${window.location.origin}/invitacion#${state.token}`}
          />
          <p className="muted">
            {t`Caduca el ${dateTimeLabel(state.expiresAt)}.`}
          </p>
        </Notice>
        <a className="button" href="/admin/team">
          {t("Invitar a otra persona")}
        </a>
      </div>
    );

  return (
    <form action={action} className="work-form">
      {state.phase === "FAILED" ? (
        <Notice tone="critical" role="alert" title={t("No se pudo invitar")}>
          <p>{state.message}</p>
        </Notice>
      ) : null}
      <Field label={t("Correo electrónico")}>
        <input
          name="email"
          type="email"
          required
          autoComplete="off"
          placeholder={t("nombre@organizacion")}
        />
      </Field>
      <Field
        label={t("Espacio")}
        help={t("Verá las bases abiertas a todo el espacio.")}
      >
        <select
          name="spaceId"
          value={spaceId}
          onChange={(event) => setSpaceId(event.target.value)}
        >
          {spaces.map((space) => (
            <option key={space.id} value={space.id}>
              {space.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label={t("Rol")}>
        <select
          name="role"
          value={role}
          onChange={(event) => setRole(event.target.value as typeof role)}
        >
          {VAULT_ROLES.map((value) => (
            <option key={value} value={value}>
              {roleLabel(value)}
            </option>
          ))}
        </select>
      </Field>
      <p className="work-hint">{ROLE_EFFECT[role]}</p>
      {closed.length ? (
        <fieldset className="permit-list">
          <legend>{t("Bases privadas a las que también entra")}</legend>
          {closed.map((base) => (
            <label key={base.id}>
              <input type="checkbox" name="privateBase" value={base.id} />
              {base.name}
            </label>
          ))}
        </fieldset>
      ) : null}
      <Field label={t("El enlace sirve durante")}>
        <select name="expiresInDays" defaultValue="7">
          <option value="1">{t("1 día")}</option>
          <option value="7">{t("7 días")}</option>
          <option value="30">{t("30 días")}</option>
        </select>
      </Field>
      <button type="submit" className="button-primary" disabled={pending}>
        {pending ? t("Creando el enlace…") : t("Crear el enlace")}
      </button>
    </form>
  );
}
