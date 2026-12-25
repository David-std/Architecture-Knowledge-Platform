import { localized, t } from "../../lib/i18n";
import { Notice, TechDetails } from "../components/ui";
import { errorCode } from "../../lib/settings";

const REFUSALS: Readonly<Record<string, string>> = localized(() => ({
  CONTEXT_REVISION_CHANGED: t(
    "El conocimiento de la base cambió después de empezar la sesión, y AKP rechaza los cambios en ella mientras siga así.",
  ),
}));

/** The outcome of the last form sent from a decision or a session. */
export function ActionResult({
  notice,
  error,
}: {
  notice?: string | undefined;
  error?: string | undefined;
}) {
  return (
    <>
      {notice ? <Notice tone="ok" role="status" title={notice} /> : null}
      {error ? (
        <Notice
          tone="critical"
          role="alert"
          title={t("No se pudo completar la acción")}
        >
          <p>
            {REFUSALS[errorCode(new Error(error))] ??
              t(
                "El servidor no la aceptó. Comprueba los datos y el estado que muestra esta página antes de repetirla.",
              )}
          </p>
          <TechDetails items={[[t("Respuesta del servidor"), error]]} />
        </Notice>
      ) : null}
    </>
  );
}
