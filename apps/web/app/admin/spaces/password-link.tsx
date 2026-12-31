"use client";
import { useActionState } from "react";
import { t } from "../../../lib/i18n";
import { dateTimeLabel } from "../../../lib/labels";
import { CopyValue } from "../../components/copy-value";
import { Notice } from "../../components/ui";
import { makePasswordLink, type PasswordLink } from "./actions";

/** For a person who forgot their password: a link that is shown once. */
export function PasswordLinkButton({
  organizationId,
  userId,
}: {
  organizationId: string;
  userId: string;
}) {
  const [state, make, making] = useActionState<PasswordLink, FormData>(
    makePasswordLink,
    {},
  );
  if (state.token)
    return (
      <Notice tone="ok" role="status" title={t("Enlace para otra contraseña")}>
        <p>
          {t(
            "Cópialo y envíaselo. Sirve una sola vez y no se volverá a mostrar.",
          )}
        </p>
        <CopyValue
          label={t("el enlace")}
          // After the #, so that no server on the way writes it down.
          value={`${window.location.origin}/contrasena#${state.token}`}
        />
        <p className="muted">
          {t`Caduca el ${dateTimeLabel(state.expiresAt!)}.`}
        </p>
      </Notice>
    );
  return (
    <form action={make} className="work-form">
      <input type="hidden" name="organizationId" value={organizationId} />
      <input type="hidden" name="userId" value={userId} />
      {state.problem ? (
        <Notice tone="critical" role="alert" title={state.problem} />
      ) : null}
      <button type="submit" disabled={making}>
        {t("Olvidó su contraseña: crear enlace")}
      </button>
    </form>
  );
}
