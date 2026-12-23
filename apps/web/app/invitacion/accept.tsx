"use client";

import { useEffect, useRef, useState } from "react";
import { t } from "../../lib/i18n";
import { dateTimeLabel, roleLabel } from "../../lib/labels";
import { WAITING, rememberPage } from "../../lib/return-to";
import { organizationRefusal } from "../../lib/organizations";
import { Field } from "../components/field";
import { Notice } from "../components/ui";

interface Invitation {
  organization: string;
  space: string;
  email: string;
  role: string;
  invitedBy: string | null;
  expiresAt: string;
  accountExists: boolean;
}

async function send(step: string, body: object) {
  const response = await fetch("/api/invitation", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ step, ...body }),
  });
  const result = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  > & { code?: string; violations?: string[] };
  return { ok: response.ok, status: response.status, result };
}

const refusal = (result: { code?: string; violations?: string[] }) =>
  organizationRefusal(result.violations?.[0] ?? result.code ?? "UNAVAILABLE");

export function AcceptInvitation() {
  const link = useRef("");
  const [token, setToken] = useState("");
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const [problem, setProblem] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [sending, setSending] = useState(false);
  const [signInFirst, setSignInFirst] = useState(false);

  useEffect(() => {
    // Read once: the address stops showing the link as soon as it is known.
    link.current ||=
      window.location.hash.slice(1) ||
      window.sessionStorage.getItem(WAITING) ||
      "";
    const held = link.current;
    window.history.replaceState(null, "", window.location.pathname);
    void send("preview", { token: held }).then(({ ok, result }) => {
      setToken(held);
      if (ok) setInvitation(result as unknown as Invitation);
      else {
        window.sessionStorage.removeItem(WAITING);
        setInvalid(true);
        setProblem(refusal(result));
      }
    });
  }, []);

  async function accept(step: string, body: object = {}) {
    setSending(true);
    setProblem("");
    const { ok, status, result } = await send(step, { token, ...body });
    if (ok) {
      window.sessionStorage.removeItem(WAITING);
      window.location.assign("/");
      return;
    }
    setSending(false);
    if (status === 401) {
      window.sessionStorage.setItem(WAITING, token);
      rememberPage("/invitacion");
      setSignInFirst(true);
    } else setProblem(refusal(result));
  }

  if (invalid)
    return (
      <>
        <h1>{t("Esta invitación no se puede usar")}</h1>
        <p className="sign-in-lead">{problem}</p>
        <a className="button" href="/login">
          {t("Ir al acceso")}
        </a>
      </>
    );
  if (!invitation)
    return (
      <p className="muted" role="status">
        {t("Abriendo la invitación…")}
      </p>
    );
  return (
    <>
      <h1>{t`Te invitaron a ${invitation.organization}`}</h1>
      <p className="sign-in-lead">
        {invitation.invitedBy
          ? t`${invitation.invitedBy} te añade al espacio ${invitation.space}, con el rol ${roleLabel(invitation.role)}.`
          : t`Entrarás en el espacio ${invitation.space}, con el rol ${roleLabel(invitation.role)}.`}
      </p>
      {problem ? (
        <Notice tone="critical" role="alert" title={t("No se pudo aceptar")}>
          <p>{problem}</p>
        </Notice>
      ) : null}
      {invitation.accountExists ? (
        <div className="sign-in-form">
          <p>{t`Ya tienes una cuenta: ${invitation.email}.`}</p>
          {signInFirst ? (
            <>
              <p>{t("Entra con ella y volverás aquí para aceptar.")}</p>
              <a className="button button-primary" href="/login">
                {t("Entrar")}
              </a>
            </>
          ) : (
            <button
              type="button"
              className="button-primary"
              disabled={sending}
              onClick={() => void accept("signed-in")}
            >
              {sending ? t("Un momento…") : t("Aceptar con mi cuenta")}
            </button>
          )}
        </div>
      ) : (
        <form
          className="sign-in-form"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            void accept("accept", {
              displayName: String(form.get("displayName") ?? ""),
              password: String(form.get("password") ?? ""),
            });
          }}
        >
          <label htmlFor="email">{t("Correo electrónico")}</label>
          <input
            id="email"
            type="email"
            value={invitation.email}
            autoComplete="username"
            readOnly
          />
          <Field label={t("Tu nombre")}>
            <input name="displayName" required autoComplete="name" autoFocus />
          </Field>
          <Field
            label={t("Contraseña")}
            help={t(
              "Al menos 12 caracteres. Una frase que recuerdes sirve mejor que muchos símbolos.",
            )}
          >
            <input
              id="password"
              name="password"
              type="password"
              required
              minLength={12}
              autoComplete="new-password"
            />
          </Field>
          <button type="submit" className="button-primary" disabled={sending}>
            {sending ? t("Un momento…") : t("Crear mi cuenta y entrar")}
          </button>
          <p className="muted">
            {t`El enlace caduca el ${dateTimeLabel(invitation.expiresAt)}.`}
          </p>
        </form>
      )}
    </>
  );
}
