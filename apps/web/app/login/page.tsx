import { localized, t } from "../../lib/i18n";
import { diagonalsImage } from "../../lib/diagonals";
import { Brand } from "../components/brand";
import { CopyValue } from "../components/copy-value";
import { Icon } from "../components/icons";
import { Language } from "../components/language";
import { Notice } from "../components/ui";
import { SignInArt } from "./sign-in-art";

type LoginPageProps = {
  searchParams: Promise<{ error?: string }>;
};

type SignInMethods = {
  oidc: { enabled: boolean; displayName?: string };
};

/** Sign-in methods the API offers; OIDC appears only when configured. */
async function signInMethods(): Promise<SignInMethods> {
  try {
    const response = await fetch(
      `${process.env.AKP_API_URL ?? "http://127.0.0.1:8080"}/v1/auth/methods`,
      { cache: "no-store", signal: AbortSignal.timeout(3000) },
    );
    if (response.ok) return (await response.json()) as SignInMethods;
  } catch {
    // The password form still renders; the API reports unavailability.
  }
  return { oidc: { enabled: false } };
}

const LOGIN_ERRORS: Record<string, { title: string; detail: string }> =
  localized(() => ({
    invalid: {
      title: t("Credenciales no válidas"),
      detail: t("El correo o la contraseña no son correctos."),
    },
    throttled: {
      title: t("Demasiados intentos"),
      detail: t(
        "El acceso está bloqueado temporalmente tras varios intentos fallidos. Espera unos minutos y vuelve a intentarlo.",
      ),
    },
    oidc: {
      title: t("No se pudo completar el acceso"),
      detail: t(
        "El proveedor de identidad no confirmó una cuenta autorizada en esta consola.",
      ),
    },
    unavailable: {
      title: t("Servicio no disponible"),
      detail: t(
        "No se pudo verificar el acceso. Comprueba que el servidor de AKP esté iniciado.",
      ),
    },
  }));

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const { error } = await searchParams;
  const methods = await signInMethods();
  const alert = error ? LOGIN_ERRORS[error] : undefined;

  return (
    <>
      <div
        className="sign-in-lines"
        aria-hidden="true"
        style={{ backgroundImage: diagonalsImage() }}
      />
      <main className="sign-in">
        <SignInArt />
        <div className="sign-in-panel">
          <div className="sign-in-brand">
            <Brand />
            <Language />
          </div>
          <h1>{t("Acceso a la consola")}</h1>
          <p className="sign-in-lead">
            {t(
              "El conocimiento de tu equipo: consultarlo, revisarlo y saber de dónde sale.",
            )}
          </p>

          {alert ? (
            <Notice tone="critical" role="alert" title={alert.title}>
              <p>{alert.detail}</p>
            </Notice>
          ) : null}

          <form
            className="sign-in-form"
            action="/api/auth/session"
            method="post"
          >
            <label htmlFor="email">{t("Correo electrónico")}</label>
            <input
              id="email"
              name="email"
              type="email"
              required
              autoComplete="username"
              placeholder={t("nombre@organizacion")}
              autoFocus
            />
            <label htmlFor="password">{t("Contraseña")}</label>
            <input
              id="password"
              name="password"
              type="password"
              required
              autoComplete="current-password"
            />
            <button type="submit" className="button-primary">
              {t("Entrar a la consola")}
            </button>
          </form>

          {methods.oidc.enabled ? (
            <form
              className="sign-in-form"
              action="/api/auth/oidc/start"
              method="post"
            >
              <button type="submit">
                {t("Entrar con")}{" "}
                {methods.oidc.displayName ?? t("el proveedor de identidad")}
              </button>
            </form>
          ) : null}

          <ul className="sign-in-help">
            <li>
              <Icon name="people" />
              {t(
                "¿Sin cuenta? Entra con el enlace de invitación de tu equipo y elige tu contraseña",
              )}
            </li>
            <li>
              <Icon name="key" />
              <details>
                <summary>
                  {t("¿La has olvidado? Quien lleva el servidor te pone otra")}
                </summary>
                <CopyValue
                  label={t("la orden")}
                  value="akp-operator user set-password --email tu@correo"
                />
              </details>
            </li>
            <li>
              <Icon name="agent" />
              {t("Los programas entran con un token de API, no aquí")}
            </li>
            <li>
              <Icon name="audit" />
              {t("Cada cambio queda en la auditoría")}
            </li>
          </ul>
        </div>
      </main>
    </>
  );
}
