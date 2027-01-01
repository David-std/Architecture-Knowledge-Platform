import { t } from "../../../lib/i18n";
import {
  localModelValue,
  type LocalModel,
  type ModelRolesResponse,
} from "../../../lib/settings";
import { Field } from "../../components/field";
import { Status } from "../../components/ui";
import { saveEveryRole } from "./actions";
import { HostedFields } from "./role-section";

/** Who does the work of every task, chosen once. */
export function EveryTask({
  view,
  installed,
}: {
  view: ModelRolesResponse;
  installed: readonly LocalModel[];
}) {
  const settings = view.roles.map(({ setting }) => setting);
  const isHosted = (setting: (typeof settings)[number]) =>
    Boolean(setting && "credentialEnv" in setting);
  const all = (kind: string) => {
    const same = (setting: (typeof settings)[number]) =>
      kind === "HOSTED" ? isHosted(setting) : setting?.providerKind === kind;
    return (
      settings.some(same) &&
      settings.every((setting) => !setting || same(setting))
    );
  };
  const hosted = view.roles.find(({ setting }) => isHosted(setting));
  const roles = view.roles
    // Every search waits for the Reader: it is chosen on its own, below.
    .filter(
      ({ role, setting }) =>
        role !== "EVIDENCE_READER" || setting || view.deployment.evidenceReader,
    )
    .map(({ role }) => (
      <input key={role} type="hidden" name="role" value={role} />
    ));
  const choice = (
    kind: string,
    title: string,
    about: string,
    fields: React.ReactNode,
    available = true,
  ) => (
    <form
      action={saveEveryRole}
      className={`box model-option${kind === "HOSTED" ? " is-hosted" : ""}`}
    >
      <h3>
        {title}
        {all(kind) ? <Status tone="ok">{t("En uso")}</Status> : null}
      </h3>
      <p>{about}</p>
      <input type="hidden" name="spaceId" value={view.spaceId} />
      <input type="hidden" name="providerKind" value={kind} />
      {roles}
      {fields}
      {available ? (
        <div className="actions">
          <button type="submit" className="button-primary">
            {t("Usar para todo")}
          </button>
        </div>
      ) : null}
    </form>
  );
  const external = view.modelResidency === "EXTERNAL_ALLOWED";
  return (
    <section className="section" aria-labelledby="todas-las-tareas">
      <h2 id="todas-las-tareas">{t("Quién hace el trabajo")}</h2>
      <div className="boxes model-options">
        {external
          ? choice(
              "ASSISTANT",
              t("El asistente de cada persona"),
              t(
                "Con la suscripción que ya tienen, sin claves. Cada respuesta espera a que se la pidas a tu asistente.",
              ),
              null,
            )
          : null}
        {choice(
          "OLLAMA_LOCAL",
          t("Un modelo de este servidor"),
          t("El texto no sale de aquí."),
          installed.length ? (
            <Field label={t("Modelo")}>
              <select name="localModel" required defaultValue="">
                <option value="">{t("Elige un modelo")}</option>
                {installed.map((each) => (
                  <option
                    key={localModelValue(each)}
                    value={localModelValue(each)}
                  >
                    {each.seesPictures === false
                      ? t`${each.model} (no ve imágenes)`
                      : each.model}
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <p>
              {t(
                "Este servidor no encuentra ninguno. Instala Ollama, descarga un modelo y vuelve a esta página. Si AKP está en contenedores, quien lo instaló tiene que indicar dónde está Ollama con AKP_OLLAMA_FORWARD.",
              )}
            </p>
          ),
          installed.length > 0,
        )}
        {external
          ? choice(
              "HOSTED",
              t("Un modelo externo, con clave de API"),
              t("Se paga por uso y no espera a nadie."),
              <HostedFields
                setting={hosted?.setting ?? null}
                present={hosted?.credentialPresent ?? null}
                services={view.services}
                anthropic
              />,
            )
          : null}
      </div>
    </section>
  );
}
