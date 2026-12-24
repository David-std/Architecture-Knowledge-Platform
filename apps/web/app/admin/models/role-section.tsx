import { t } from "../../../lib/i18n";
import { Help } from "../../components/help";
import { Field } from "../../components/field";
import {
  ASSISTANT_ROLES,
  localModelValue,
  MODEL_ROLE_INFO,
  type LocalModel,
  providerLabel,
  type ModelRoleSetting,
  type ModelRoleView,
  type ModelRolesResponse,
} from "../../../lib/settings";
import { Notice, Status, TechDetails } from "../../components/ui";
import { resetModelRole, saveModelRole, verifyModelRole } from "./actions";

/**
 * One model-backed task of a space: the model in use and the forms to
 * change, verify or reset it. `returnTo` is the page the forms go back to.
 */
export function RoleSection({
  spaceId,
  role,
  deployment,
  hostedAllowed,
  installed,
  returnTo,
  byAssistant = false,
}: {
  returnTo?: string;
  /** The space's work is done by assistants, which already ask in both languages. */
  byAssistant?: boolean;
  spaceId: string;
  role: ModelRoleView;
  deployment: ModelRolesResponse["deployment"];
  hostedAllowed: boolean;
  installed: readonly LocalModel[];
}) {
  const info = MODEL_ROLE_INFO[role.role] ?? {
    label: role.role,
    description: "",
  };
  const current = role.setting;
  const local = current?.providerKind === "OLLAMA_LOCAL" ? current : null;
  const hosted = current?.providerKind === "ANTHROPIC" ? current : null;
  const endpoint =
    current?.providerKind === "OPENAI_COMPATIBLE" ? current : null;
  // The one in use stays on the list even if its server is off right now.
  const choices = [
    ...(local &&
    !installed.some((each) => localModelValue(each) === localModelValue(local))
      ? [local]
      : []),
    ...installed,
  ];
  const servers = new Set(choices.map((choice) => choice.baseUrl)).size;
  const isReader = role.role === "EVIDENCE_READER";
  const fallback =
    role.source === "DEPLOYMENT"
      ? role.role === "EVIDENCE_READER"
        ? (deployment.evidenceReader?.model ?? deployment.answerWriter?.model)
        : deployment.answerWriter?.model
      : undefined;
  const forms = (
    <>
      <div className="boxes model-options">
        {hostedAllowed && ASSISTANT_ROLES.has(role.role) ? (
          <ProviderForm
            title={t("El asistente de cada persona")}
            note={
              role.role === "ANSWER_WRITER"
                ? t(
                    "Quien pregunta recibe la respuesta de su propio asistente, con su suscripción y sin claves en este servidor. AKP comprueba las citas igual.",
                  )
                : t(
                    "Lo hacen los asistentes conectados del equipo, con la suscripción de cada persona y sin claves en este servidor. Leerán documentos que nadie ha revisado todavía, y el trabajo espera hasta que alguno esté abierto.",
                  )
            }
            spaceId={spaceId}
            role={role.role}
            providerKind="ASSISTANT"
            returnTo={returnTo}
          >
            {null}
          </ProviderForm>
        ) : null}
        <ProviderForm
          title={t("Modelo local (Ollama)")}
          note={
            role.role === "SOURCE_SCREENING"
              ? t(
                  "El texto no sale de este servidor. Un modelo local pequeño puede pasar por alto muchos intentos: úsalo solo si la política exige procesar en local.",
                )
              : t(
                  "El texto no sale de este servidor. El modelo queda fijado por su huella.",
                )
          }
          spaceId={spaceId}
          role={role.role}
          providerKind="OLLAMA_LOCAL"
          returnTo={returnTo}
        >
          <Field
            label={t("Modelo")}
            help={t(
              "Los que tiene instalados Ollama en este servidor. AKP recuerda la huella del que elijas y avisa si cambia.",
            )}
          >
            <select
              name="localModel"
              required
              defaultValue={local ? localModelValue(local) : ""}
            >
              <option value="">
                {choices.length
                  ? t("Elige un modelo")
                  : t("No hay ninguno instalado")}
              </option>
              {choices.map((choice) => (
                <option
                  key={localModelValue(choice)}
                  value={localModelValue(choice)}
                >
                  {choice.model}
                  {servers > 1
                    ? ` (${localModelValue(choice).split(" ")[0]!.replace("http://", "")})`
                    : ""}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label={t("Tiempo máximo")}
            help={t("En segundos. Vacío: el del servidor.")}
          >
            <input
              name="timeoutSeconds"
              type="number"
              min={1}
              max={600}
              defaultValue={local?.timeoutMs ? local.timeoutMs / 1000 : ""}
              placeholder="18"
            />
          </Field>
        </ProviderForm>

        {hostedAllowed && isReader ? (
          <ProviderForm
            title={t("Servidor externo permitido")}
            note={t(
              "Los pasajes que lee salen de este servidor. La dirección debe estar en la lista que permite el operador.",
            )}
            spaceId={spaceId}
            role={role.role}
            providerKind="OPENAI_COMPATIBLE"
            returnTo={returnTo}
          >
            <Field label={t("Modelo")}>
              <input
                name="model"
                required
                defaultValue={endpoint?.model ?? ""}
                placeholder={t("Nombre del modelo en ese servidor")}
              />
            </Field>
            <Field label={t("Dirección del servidor")}>
              <input
                name="baseUrl"
                type="url"
                required
                pattern="https://.+"
                defaultValue={endpoint?.baseUrl ?? ""}
                placeholder={t("https://…")}
              />
            </Field>
            <Field
              label={t("Variable con la clave")}
              help={t(
                "El nombre de la variable del servidor que guarda la clave, nunca la clave.",
              )}
            >
              <input
                name="credentialEnv"
                required
                pattern="AKP_[A-Z0-9_]+_API_KEY"
                defaultValue={endpoint?.credentialEnv ?? ""}
                placeholder="AKP_READER_API_KEY"
              />
            </Field>
          </ProviderForm>
        ) : hostedAllowed ? (
          <ProviderForm
            title={t("Anthropic (servicio externo)")}
            note={
              role.role === "QUERY_TRANSLATOR"
                ? t("La pregunta se envía al proveedor.")
                : role.role !== "ANSWER_WRITER"
                  ? t("El texto de cada documento se envía al proveedor.")
                  : t("Los pasajes citados se envían al proveedor.")
            }
            spaceId={spaceId}
            role={role.role}
            providerKind="ANTHROPIC"
            returnTo={returnTo}
          >
            <Field label={t("Modelo")}>
              <input
                name="model"
                required
                defaultValue={hosted?.model ?? ""}
                placeholder={t("ID del modelo en Anthropic")}
              />
            </Field>
            <KeyField setting={hosted} present={role.credentialPresent} />
            <Field label={t("Esfuerzo")}>
              <select name="effort" defaultValue={hosted?.effort ?? ""}>
                <option value="">{t("Medio (predeterminado)")}</option>
                <option value="low">{t("Bajo")}</option>
                <option value="medium">{t("Medio")}</option>
                <option value="high">{t("Alto")}</option>
              </select>
            </Field>
          </ProviderForm>
        ) : null}
      </div>

      {current ? (
        <form action={resetModelRole}>
          <input type="hidden" name="spaceId" value={spaceId} />
          <input type="hidden" name="role" value={role.role} />
          <input type="hidden" name="returnTo" value={returnTo ?? ""} />
          <button type="submit">{t("Quitar este modelo")}</button>
        </form>
      ) : null}
    </>
  );
  const change = (
    <>
      {current || fallback ? t("Cambiar de modelo") : t("Elegir un modelo")}
      <span className="visually-hidden">
        {t(" para ")}
        {info.label}
      </span>
    </>
  );
  return (
    <section className="box model-role" aria-labelledby={`role-${role.role}`}>
      <div>
        <div className="with-help">
          <h3 id={`role-${role.role}`}>{info.label}</h3>
          <Help about={info.label}>{info.description}</Help>
        </div>
        {current &&
        current.providerKind !== "OLLAMA_LOCAL" &&
        current.providerKind !== "ASSISTANT" &&
        !role.credentialPresent ? (
          <Notice
            tone="critical"
            title={t("Falta la clave del servicio externo")}
          >
            <p>{t("Pégala en «Cambiar de modelo».")}</p>
          </Notice>
        ) : null}
        {role.residencyAllowed === false ? (
          <Notice tone="critical" title={t("Este modelo no se usará")}>
            <p>
              {t(
                "La política del espacio exige procesar los textos en local. Elige un modelo local.",
              )}
            </p>
          </Notice>
        ) : null}
      </div>
      <div className="model-control">
        <p className="model-state">
          {current || fallback ? (
            <>
              {t("En uso: ")}
              <strong>
                {current?.providerKind === "ASSISTANT"
                  ? t("El asistente de cada persona")
                  : (current?.model ?? fallback)}
              </strong>
            </>
          ) : role.role === "QUERY_TRANSLATOR" && byAssistant ? (
            <>
              {t("En uso: ")}
              <strong>{t("El asistente de cada persona")}</strong>
            </>
          ) : (
            <>
              <strong>{t("Sin modelo")}</strong>
              <Status tone="quiet">
                {role.role === "ANSWER_WRITER"
                  ? t("Las respuestas están desactivadas")
                  : t("Esta tarea no se hace")}
              </Status>
            </>
          )}
        </p>
        <div className="disclosures">
          {returnTo ? null : (
            <details>
              <summary>{change}</summary>
              {forms}
            </details>
          )}
          {current ? (
            <TechDetails
              items={[
                [t("Proveedor"), providerLabel(current)],
                [t("Modelo"), current.model],
                [t("Huella"), local?.modelDigest],
                [t("Servidor"), local?.baseUrl ?? endpoint?.baseUrl],
                [
                  t("Variable con la clave"),
                  hosted?.credentialEnv ?? endpoint?.credentialEnv,
                ],
              ]}
            />
          ) : null}
        </div>
      </div>
      {returnTo ? <div className="model-forms">{forms}</div> : null}
    </section>
  );
}

/** The key of a service: pasted here, kept encrypted and never shown. */
export function KeyField({
  setting,
  present,
}: {
  setting: { credentialEnv?: string } | null;
  present: boolean | null;
}) {
  return (
    <>
      <input
        type="hidden"
        name="credentialEnv"
        value={setting?.credentialEnv ?? ""}
      />
      <Field label={t("Clave de API")} optional={present === true}>
        <input
          name="apiKey"
          type="password"
          autoComplete="off"
          spellCheck={false}
          required={present !== true}
          placeholder={present ? t("Ya hay una guardada") : undefined}
        />
      </Field>
    </>
  );
}

function ProviderForm({
  title,
  note,
  spaceId,
  role,
  providerKind,
  returnTo,
  children,
}: {
  title: string;
  note: string;
  spaceId: string;
  role: string;
  providerKind: ModelRoleSetting["providerKind"];
  returnTo: string | undefined;
  children: React.ReactNode;
}) {
  return (
    <form action={saveModelRole} className="box model-option">
      <div className="with-help">
        <h3>{title}</h3>
        <Help about={title}>{note}</Help>
      </div>
      <input type="hidden" name="spaceId" value={spaceId} />
      <input type="hidden" name="role" value={role} />
      <input type="hidden" name="returnTo" value={returnTo ?? ""} />
      <input type="hidden" name="providerKind" value={providerKind} />
      {children}
      <div className="actions">
        <button type="submit" className="button-primary">
          {t("Usar este modelo")}
        </button>
        <button type="submit" formAction={verifyModelRole}>
          {t("Comprobar sin guardar")}
        </button>
      </div>
    </form>
  );
}
