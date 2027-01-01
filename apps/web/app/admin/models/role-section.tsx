import { t } from "../../../lib/i18n";
import { Help } from "../../components/help";
import { Field } from "../../components/field";
import {
  ASSISTANT_ROLES,
  localModelValue,
  MODEL_ROLE_INFO,
  type LocalModel,
  type ModelService,
  serviceOf,
  modelWork,
  providerLabel,
  type ModelRoleSetting,
  type ModelRoleView,
  type ModelRolesResponse,
} from "../../../lib/settings";
import { Notice, Status, TechDetails } from "../../components/ui";
import {
  readAgainForRole,
  resetModelRole,
  saveModelRole,
  verifyModelRole,
} from "./actions";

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
  services,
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
  services: readonly ModelService[];
}) {
  const info = MODEL_ROLE_INFO[role.role] ?? {
    label: role.role,
    description: "",
  };
  const current = role.setting;
  const local = current?.providerKind === "OLLAMA_LOCAL" ? current : null;
  const endpoint =
    current?.providerKind === "OPENAI_COMPATIBLE" ? current : null;
  // The one in use stays on the list even if its server is off right now.
  const choices = [
    ...(local &&
    !installed.some((each) => localModelValue(each) === localModelValue(local))
      ? [local]
      : []),
    ...installed.filter(
      ({ seesPictures }) =>
        role.role !== "IMAGE_READER" || seesPictures !== false,
    ),
  ];
  const servers = new Set(choices.map((choice) => choice.baseUrl)).size;
  const isReader = role.role === "EVIDENCE_READER";
  // The translator that comes with AKP has no name a person would know.
  const assistants = t("El asistente de cada persona");
  const included =
    role.role === "QUERY_TRANSLATOR" &&
    deployment.queryTranslator?.model === "opus-mt"
      ? t("Traductor incluido en AKP")
      : role.role === "QUERY_CORRECTOR"
        ? t("Corrector incluido en AKP")
        : undefined;
  const fallback =
    role.source === "DEPLOYMENT"
      ? role.role === "EVIDENCE_READER"
        ? (deployment.evidenceReader?.model ?? deployment.answerWriter?.model)
        : role.role === "QUERY_TRANSLATOR"
          ? (included ?? deployment.queryTranslator?.model)
          : deployment.answerWriter?.model
      : role.role === "QUERY_CORRECTOR"
        ? included
        : undefined;
  const work = modelWork(current, role.state);
  const without = role.state?.without ?? 0;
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
            title={t("Otro servidor permitido")}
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
        ) : null}
        {hostedAllowed ? (
          <ProviderForm
            title={t("Modelo externo, con clave de API")}
            note={
              role.role === "QUERY_TRANSLATOR" ||
              role.role === "QUERY_CORRECTOR"
                ? t("La pregunta se envía al servicio que elijas.")
                : role.role === "ANSWER_WRITER" || isReader
                  ? t("Los pasajes se envían al servicio que elijas.")
                  : t(
                      "El texto de cada documento se envía al servicio que elijas.",
                    )
            }
            spaceId={spaceId}
            role={role.role}
            providerKind="HOSTED"
            returnTo={returnTo}
          >
            <HostedFields
              setting={current}
              present={role.credentialPresent}
              services={services}
              anthropic={!isReader}
            />
          </ProviderForm>
        ) : null}
      </div>

      {current ? (
        <form action={resetModelRole}>
          <input type="hidden" name="spaceId" value={spaceId} />
          <input type="hidden" name="role" value={role.role} />
          <input type="hidden" name="returnTo" value={returnTo ?? ""} />
          <button type="submit">
            {included ? t("Volver al recomendado") : t("Quitar este modelo")}
          </button>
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
                  : (current?.model ?? fallback) === "assistant"
                    ? assistants
                    : (current?.model ?? fallback)}
              </strong>
              {included && !current ? (
                <Status tone="ok">{t("Recomendado")}</Status>
              ) : null}
              {current && "credentialEnv" in current ? (
                <span className="muted">
                  {providerLabel(current, services)}
                </span>
              ) : null}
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
        {work ? (
          <p className="model-work">
            <Status tone={work.tone}>{work.text}</Status>
          </p>
        ) : null}
        {without ? (
          <form action={readAgainForRole} className="model-without">
            <p>
              {without === 1
                ? t("1 documento aprobado se quedó sin esta tarea.")
                : t`${without >= 1000 ? "1000+" : without} documentos aprobados se quedaron sin esta tarea.`}
            </p>
            {current ? (
              <>
                <input type="hidden" name="spaceId" value={spaceId} />
                <input type="hidden" name="role" value={role.role} />
                <input type="hidden" name="returnTo" value={returnTo ?? ""} />
                <button type="submit">{t("Pasárselos ahora")}</button>
              </>
            ) : null}
          </form>
        ) : null}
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
                [t("Servicio"), providerLabel(current, services)],
                [t("Modelo"), current.model],
                [t("Huella"), local?.modelDigest],
                [t("Servidor"), local?.baseUrl ?? endpoint?.baseUrl],
                [
                  t("Clave"),
                  "credentialEnv" in current
                    ? current.credentialEnv?.startsWith("STORED_")
                      ? t("Guardada y cifrada en AKP")
                      : current.credentialEnv
                    : null,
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

/** Which service, which of its models and the key, kept encrypted. */
export function HostedFields({
  setting,
  present,
  services,
  anthropic,
}: {
  setting: ModelRoleSetting | null;
  present: boolean | null;
  services: readonly ModelService[];
  /** Whether the task can be done by Anthropic, which has its own protocol. */
  anthropic: boolean;
}) {
  const service = serviceOf(setting);
  const known =
    service === "ANTHROPIC" ||
    services.some(({ baseUrl }) => baseUrl === service);
  const kept =
    known && setting && "credentialEnv" in setting && present === true
      ? (setting.credentialEnv ?? "")
      : "";
  return (
    <>
      <input type="hidden" name="keptService" value={kept ? service : ""} />
      <input type="hidden" name="credentialEnv" value={kept} />
      <Field label={t("Servicio")}>
        <select name="service" required defaultValue={known ? service : ""}>
          <option value="">{t("Elige un servicio")}</option>
          {anthropic ? <option value="ANTHROPIC">Anthropic</option> : null}
          {services.map(({ name, baseUrl }) => (
            <option key={baseUrl} value={baseUrl}>
              {name}
            </option>
          ))}
        </select>
      </Field>
      <Field
        label={t("Modelo")}
        help={t("El nombre exacto con el que lo llama el servicio.")}
      >
        <input
          name="model"
          required
          defaultValue={known ? (setting?.model ?? "") : ""}
          spellCheck={false}
          placeholder={t("Nombre del modelo en ese servicio")}
        />
      </Field>
      <Field label={t("Clave de API")} optional={Boolean(kept)}>
        <input
          name="apiKey"
          type="password"
          autoComplete="off"
          spellCheck={false}
          required={!kept}
          placeholder={kept ? t("Ya hay una guardada") : undefined}
        />
      </Field>
      {anthropic ? (
        <Field
          label={t("Esfuerzo")}
          help={t("Cuánto piensa antes de contestar. Solo lo usa Anthropic.")}
        >
          <select
            name="effort"
            defaultValue={
              setting?.providerKind === "ANTHROPIC"
                ? (setting.effort ?? "")
                : ""
            }
          >
            <option value="">{t("Medio (predeterminado)")}</option>
            <option value="low">{t("Bajo")}</option>
            <option value="medium">{t("Medio")}</option>
            <option value="high">{t("Alto")}</option>
          </select>
        </Field>
      ) : null}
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
  providerKind: ModelRoleSetting["providerKind"] | "HOSTED";
  returnTo: string | undefined;
  children: React.ReactNode;
}) {
  return (
    <form
      action={saveModelRole}
      className={`box model-option${providerKind === "HOSTED" ? " is-hosted" : ""}`}
    >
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
