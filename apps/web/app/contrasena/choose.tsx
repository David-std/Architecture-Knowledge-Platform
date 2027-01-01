"use client";

import { useEffect, useRef, useState } from "react";
import { t } from "../../lib/i18n";
import { organizationRefusal } from "../../lib/organizations";
import { Field } from "../components/field";
import { Notice } from "../components/ui";

async function send(body: object) {
  const response = await fetch("/api/password-link", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = (await response.json().catch(() => ({}))) as {
    email?: string;
    code?: string;
    violations?: string[];
  };
  return {
    email: response.ok ? result.email : undefined,
    problem: organizationRefusal(
      result.violations?.[0] ?? result.code ?? "UNAVAILABLE",
    ),
  };
}

export function ChoosePassword() {
  const link = useRef("");
  const [email, setEmail] = useState("");
  const [problem, setProblem] = useState("");
  const [sending, setSending] = useState(false);

  useEffect(() => {
    // Read once: the address stops showing the link as soon as it is known.
    link.current ||= window.location.hash.slice(1);
    window.history.replaceState(null, "", window.location.pathname);
    void send({ token: link.current }).then((answer) => {
      if (answer.email) setEmail(answer.email);
      else setProblem(answer.problem);
    });
  }, []);

  if (!email)
    return problem ? (
      <>
        <h1>{t("Este enlace no se puede usar")}</h1>
        <p className="sign-in-lead">{problem}</p>
        <a className="button" href="/login">
          {t("Ir al acceso")}
        </a>
      </>
    ) : (
      <p className="muted" role="status">
        {t("Abriendo el enlace…")}
      </p>
    );
  return (
    <>
      <h1>{t("Elige otra contraseña")}</h1>
      <p className="sign-in-lead">
        {t("Se cerrarán las sesiones que tengas abiertas.")}
      </p>
      {problem ? (
        <Notice tone="critical" role="alert" title={t("No se pudo cambiar")}>
          <p>{problem}</p>
        </Notice>
      ) : null}
      <form
        className="sign-in-form"
        onSubmit={(event) => {
          event.preventDefault();
          const password = String(
            new FormData(event.currentTarget).get("password") ?? "",
          );
          setSending(true);
          setProblem("");
          void send({ token: link.current, password }).then((answer) => {
            if (answer.email) window.location.assign("/");
            else {
              setSending(false);
              setProblem(answer.problem);
            }
          });
        }}
      >
        <label htmlFor="email">{t("Correo electrónico")}</label>
        <input
          id="email"
          type="email"
          value={email}
          autoComplete="username"
          readOnly
        />
        <Field
          label={t("Contraseña")}
          help={t(
            "Al menos 12 caracteres. Una frase que recuerdes sirve mejor que muchos símbolos.",
          )}
        >
          <input
            name="password"
            type="password"
            required
            minLength={12}
            autoComplete="new-password"
            autoFocus
          />
        </Field>
        <button type="submit" className="button-primary" disabled={sending}>
          {sending ? t("Un momento…") : t("Cambiarla y entrar")}
        </button>
      </form>
    </>
  );
}
