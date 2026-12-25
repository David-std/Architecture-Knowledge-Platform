"use client";

import { useState } from "react";
import { t } from "../../lib/i18n";
import { organizationRefusal } from "../../lib/organizations";
import { Field } from "../components/field";
import { Notice } from "../components/ui";

export function SignUpForm() {
  const [problem, setProblem] = useState("");
  const [sending, setSending] = useState(false);

  async function send(form: FormData) {
    setSending(true);
    setProblem("");
    const response = await fetch("/api/sign-up", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(Object.fromEntries(form)),
    }).catch(() => null);
    if (response?.ok) {
      window.location.assign("/getting-started");
      return;
    }
    const result = (await response?.json().catch(() => null)) as {
      code?: string;
      violations?: string[];
    } | null;
    setSending(false);
    setProblem(
      organizationRefusal(
        response?.status === 429
          ? "TOO_MANY_ACCOUNTS"
          : (result?.violations?.[0] ?? result?.code ?? "UNAVAILABLE"),
      ),
    );
  }

  return (
    <>
      {problem ? (
        <Notice
          tone="critical"
          role="alert"
          title={t("No se pudo crear la cuenta")}
        >
          <p>{problem}</p>
        </Notice>
      ) : null}
      <form
        className="sign-in-form"
        onSubmit={(event) => {
          event.preventDefault();
          void send(new FormData(event.currentTarget));
        }}
      >
        <Field label={t("Tu nombre")}>
          <input
            name="displayName"
            required
            maxLength={200}
            autoFocus
            autoComplete="name"
          />
        </Field>
        <Field label={t("Correo electrónico")}>
          <input
            name="email"
            type="email"
            required
            maxLength={320}
            autoComplete="username"
          />
        </Field>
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
          />
        </Field>
        <Field
          label={t("Tu equipo o proyecto")}
          help={t(
            "Da nombre a tu organización y a tu primera base. Se puede cambiar después.",
          )}
        >
          <input name="team" required maxLength={200} />
        </Field>
        <button type="submit" className="button-primary" disabled={sending}>
          {sending ? t("Un momento…") : t("Crear mi cuenta y entrar")}
        </button>
      </form>
    </>
  );
}
