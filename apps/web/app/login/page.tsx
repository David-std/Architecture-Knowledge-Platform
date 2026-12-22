import { CopyValue } from "../components/copy-value";
import { Icon } from "../components/icons";
import { Notice } from "../components/ui";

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

const LOGIN_ERRORS: Record<string, { title: string; detail: string }> = {
  invalid: {
    title: "Credenciales no válidas",
    detail: "El correo o la contraseña no son correctos.",
  },
  throttled: {
    title: "Demasiados intentos",
    detail:
      "El acceso está bloqueado temporalmente tras varios intentos fallidos. Espera unos minutos y vuelve a intentarlo.",
  },
  oidc: {
    title: "No se pudo completar el acceso",
    detail:
      "El proveedor de identidad no confirmó una cuenta autorizada en esta consola.",
  },
  unavailable: {
    title: "Servicio no disponible",
    detail:
      "No se pudo verificar el acceso. Comprueba que el servidor de AKP esté iniciado.",
  },
};

/** Heights of the strips the illustration is seen through. */
const LOUVERS = ["86%", "94%", "100%", "92%", "84%"];

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const { error } = await searchParams;
  const methods = await signInMethods();
  const alert = error ? LOGIN_ERRORS[error] : undefined;

  return (
    <main className="sign-in">
      <figure className="sign-in-art">
        <div aria-hidden="true">
          {LOUVERS.map((height, index) => (
            <span
              key={index}
              style={{
                height,
                backgroundPosition: `${(index / (LOUVERS.length - 1)) * 100}% 50%`,
              }}
            />
          ))}
        </div>
        <figcaption>
          Lo que sabe tu equipo, con su origen a la vista.
        </figcaption>
      </figure>
      <div className="sign-in-panel">
        <p className="sign-in-brand">
          <svg width="28" height="28" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 2L21 7.2L12 12.4L3 7.2L12 2Z" fill="#b43e18" />
            <path d="M3 7.2L12 12.4V22L3 16.8V7.2Z" fill="#231f1b" />
            <path d="M12 12.4L21 7.2V16.8L12 22V12.4Z" fill="#c9882f" />
          </svg>
          AKP
        </p>
        <h1>Acceso a la consola</h1>
        <p className="sign-in-lead">
          El conocimiento de tu equipo: consultarlo, revisarlo y saber de dónde
          sale.
        </p>

        {alert ? (
          <Notice tone="critical" role="alert" title={alert.title}>
            <p>{alert.detail}</p>
          </Notice>
        ) : null}

        <form className="sign-in-form" action="/api/auth/session" method="post">
          <label htmlFor="email">Correo electrónico</label>
          <input
            id="email"
            name="email"
            type="email"
            required
            autoComplete="username"
            placeholder="nombre@organizacion"
            autoFocus
          />
          <label htmlFor="password">Contraseña</label>
          <input
            id="password"
            name="password"
            type="password"
            required
            autoComplete="current-password"
            aria-describedby="password-hint"
          />
          <p className="muted" id="password-hint">
            La de tu cuenta local, de 12 caracteres como mínimo.
          </p>
          <button type="submit" className="button-primary">
            Entrar a la consola
          </button>
        </form>

        {methods.oidc.enabled ? (
          <form
            className="sign-in-form"
            action="/api/auth/oidc/start"
            method="post"
          >
            <button type="submit">
              Entrar con{" "}
              {methods.oidc.displayName ?? "el proveedor de identidad"}
            </button>
          </form>
        ) : null}

        <ul className="sign-in-help">
          <li>
            <Icon name="key" />
            <details>
              <summary>¿Sin contraseña? Pídela a quien administra</summary>
              <CopyValue
                label="la orden"
                value="akp-operator user set-password --email tu@correo"
              />
            </details>
          </li>
          <li>
            <Icon name="agent" />
            Los programas entran con un token de API, no aquí
          </li>
          <li>
            <Icon name="audit" />
            Cada cambio de conocimiento queda en la auditoría
          </li>
        </ul>
      </div>
    </main>
  );
}
