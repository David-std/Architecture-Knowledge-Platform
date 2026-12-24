import { t } from "../../../lib/i18n";
import {
  localModelValue,
  type LocalModel,
  type ModelRolesResponse,
} from "../../../lib/settings";
import { Field } from "../../components/field";
import { Status } from "../../components/ui";
import { saveEveryRole } from "./actions";
import { KeyField } from "./role-section";

/** Who does the work of every task, chosen once. */
export function EveryTask({
  view,
  installed,
}: {
  view: ModelRolesResponse;
  installed: readonly LocalModel[];
}) {
  const settings = view.roles.map(({ setting }) => setting);
  const all = (kind: string) =>
    settings.some((setting) => setting?.providerKind === kind) &&
    settings.every((setting) => !setting || setting.providerKind === kind);
  const hosted = settings.find(
    (setting) => setting?.providerKind === "ANTHROPIC",
  );
  const present = view.roles.some(
    ({ setting, credentialPresent }) =>
      setting?.providerKind === "ANTHROPIC" && credentialPresent,
  );
  const roles = view.roles.map(({ role }) => (
    <input key={role} type="hidden" name="role" value={role} />
  ));
  const choice = (
    kind: string,
    title: string,
    about: string,
    fields: React.ReactNode,
  ) => (
    <form action={saveEveryRole} className="box model-option">
      <h3>
        {title}
        {all(kind) ? <Status tone="ok">{t("En uso")}</Status> : null}
      </h3>
      <p>{about}</p>
      <input type="hidden" name="spaceId" value={view.spaceId} />
      <input type="hidden" name="providerKind" value={kind} />
      {roles}
      {fields}
      <div className="actions">
        <button type="submit" className="button-primary">
          {t("Usar para todo")}
        </button>
      </div>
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
              t("Con la suscripción que ya tenéis, sin claves."),
              null,
            )
          : null}
        {installed.length
          ? choice(
              "OLLAMA_LOCAL",
              t("Un modelo de este servidor"),
              t("El texto no sale de aquí."),
              <Field label={t("Modelo")}>
                <select name="localModel" required defaultValue="">
                  <option value="">{t("Elige un modelo")}</option>
                  {installed.map((each) => (
                    <option
                      key={localModelValue(each)}
                      value={localModelValue(each)}
                    >
                      {each.model}
                    </option>
                  ))}
                </select>
              </Field>,
            )
          : null}
        {external
          ? choice(
              "ANTHROPIC",
              t("Anthropic, con clave de API"),
              t("Se paga por uso y no espera a nadie."),
              <>
                <Field label={t("Modelo")}>
                  <input
                    name="model"
                    required
                    defaultValue={hosted?.model ?? ""}
                    placeholder={t("ID del modelo en Anthropic")}
                  />
                </Field>
                <KeyField
                  setting={hosted?.providerKind === "ANTHROPIC" ? hosted : null}
                  present={present}
                />
              </>,
            )
          : null}
      </div>
    </section>
  );
}
