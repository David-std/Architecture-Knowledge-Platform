import { cookies } from "next/headers";
import Link from "next/link";
import { t } from "../../lib/i18n";
import { akpOptional } from "../../lib/api";
import { timeAgo } from "../../lib/labels";
import { Field } from "../components/field";
import { Notice, PageHeader } from "../components/ui";
import { ApproveForm } from "./approve-form";
import { SignInFirst } from "./sign-in-first";

const RESULTS = () => ({
  conectada: {
    tone: "ok" as const,
    title: t("Conectada"),
    text: t("Vuelve a la aplicación: ya puede trabajar en tu nombre."),
  },
  rechazada: {
    tone: "ok" as const,
    title: t("No se conectó"),
    text: t("Esa aplicación no tiene ningún acceso a tu cuenta."),
  },
  caducada: {
    tone: "critical" as const,
    title: t("El código ya no sirve"),
    text: t("Caduca a los 10 minutos. Pide otro en la aplicación."),
  },
  error: {
    tone: "critical" as const,
    title: t("No se pudo completar"),
    text: t("Vuelve a intentarlo con un código nuevo."),
  },
});

/** Who receives the answer, in words that let the person notice a stranger. */
function returnPlace(uri: string): string {
  const url = new URL(uri);
  if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    return t("una aplicación de esta computadora");
  return url.protocol === "https:"
    ? url.host
    : t`la aplicación ${url.protocol.replace(":", "")}`;
}

export default async function ConnectPage({
  searchParams,
}: {
  searchParams: Promise<{ codigo?: string; resultado?: string }>;
}) {
  const query = await searchParams;
  const letters = (query.codigo ?? "").toUpperCase().replace(/[^A-Z]/gu, "");
  const code =
    letters.length === 8 ? `${letters.slice(0, 4)}-${letters.slice(4)}` : "";
  if (!(await cookies()).get("akp_session"))
    return (
      <main>
        <SignInFirst path={code ? `/conectar?codigo=${code}` : "/conectar"} />
        <p className="muted">{t("Primero entra con tu cuenta…")}</p>
      </main>
    );
  const [pending, vaults] = await Promise.all([
    code
      ? akpOptional<{
          signIn: {
            clientName: string;
            kind: "AGENT" | "PERSON";
            remoteAddress: string | null;
            createdAt: string;
            redirectUri: string | null;
          };
          actions: string[];
          defaultActions: string[];
          defaultDays: number;
        }>(`/v1/connections/device/${code}`)
      : null,
    akpOptional<{ vaults: Array<{ id: string; name: string }> }>("/v1/vaults"),
  ]);
  const results = RESULTS();
  const result =
    query.resultado && Object.hasOwn(results, query.resultado)
      ? results[query.resultado as keyof typeof results]
      : code && !pending
        ? results.caducada
        : null;
  const personal = pending?.signIn.kind === "PERSON";
  return (
    <main>
      <PageHeader
        title={t("Conectar una aplicación")}
        help={t(
          "Una terminal, un asistente o un editor que trabajará en AKP en tu nombre. No le das tu contraseña.",
        )}
      />
      {result ? (
        <Notice
          tone={result.tone}
          role={result.tone === "ok" ? "status" : "alert"}
          title={result.title}
        >
          <p>{result.text}</p>
        </Notice>
      ) : null}
      {pending ? (
        <section className="lead" aria-labelledby="connect-title">
          <p className="lead-kind">{code}</p>
          <h2 id="connect-title">
            {t`${pending.signIn.clientName} quiere conectarse`}
          </h2>
          <p>
            {t`Lo pidió ${timeAgo(pending.signIn.createdAt)}${pending.signIn.remoteAddress ? t` desde ${pending.signIn.remoteAddress}` : ""}.`}{" "}
            {pending.signIn.redirectUri
              ? t("Sigue solo si acabas de iniciarlo tú.")
              : t(
                  "Sigue solo si lo has iniciado tú y el código es el que ves en la aplicación.",
                )}
          </p>
          {pending.signIn.redirectUri ? (
            <p>
              {t`Al terminar vuelves a ${returnPlace(pending.signIn.redirectUri)}.`}
            </p>
          ) : null}
          <p>
            {personal
              ? t(
                  "Tendrá tus mismos permisos, incluida la administración. Es para que la uses tú, no una inteligencia artificial.",
                )
              : t(
                  "Trabajará como un agente tuyo: nunca podrá más que tú, y lo que proponga lo revisa una persona.",
                )}
          </p>
          <ApproveForm
            key={code}
            code={code}
            personal={personal}
            actions={pending.actions}
            defaultActions={pending.defaultActions}
            defaultDays={pending.defaultDays}
            bases={vaults?.vaults ?? []}
          />
        </section>
      ) : query.resultado === "conectada" ? (
        <Link className="button" href="/agents">
          {t("Ver mis aplicaciones")}
        </Link>
      ) : (
        <form className="work-form" action="/conectar">
          <Field
            label={t("Código que muestra la aplicación")}
            help={t("Ocho letras, como BCDF-GHJK.")}
          >
            <input
              name="codigo"
              className="connect-code"
              required
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={12}
              placeholder="BCDF-GHJK"
            />
          </Field>
          <button type="submit" className="button-primary">
            {t("Seguir")}
          </button>
        </form>
      )}
    </main>
  );
}
