import {
  MODEL_ROLE_INFO,
  providerLabel,
  type ModelRoleSetting,
  type ModelRoleView,
  type ModelRolesResponse,
} from "../../../lib/settings";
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
  returnTo,
}: {
  returnTo?: string;
  spaceId: string;
  role: ModelRoleView;
  deployment: ModelRolesResponse["deployment"];
  hostedAllowed: boolean;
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
  const isReader = role.role === "EVIDENCE_READER";
  return (
    <section className="settings-section" aria-labelledby={`role-${role.role}`}>
      <h2 id={`role-${role.role}`}>{info.label}</h2>
      <p className="settings-help">{info.description}</p>
      <dl className="settings-current">
        <dt>En uso</dt>
        <dd>
          {current ? (
            <>
              {providerLabel(current)} · <code>{current.model}</code>
              {current.providerKind !== "OLLAMA_LOCAL" ? (
                <>
                  {" "}
                  · credencial <code>{current.credentialEnv}</code>{" "}
                  {role.credentialPresent ? (
                    <span className="settings-badge is-ok">definida</span>
                  ) : (
                    <span className="settings-badge is-error">no definida</span>
                  )}
                </>
              ) : null}
            </>
          ) : role.source === "DEPLOYMENT" &&
            role.role === "EVIDENCE_READER" &&
            deployment.evidenceReader ? (
            <>
              Modelo del despliegue ·{" "}
              <code>{deployment.evidenceReader.model}</code>
            </>
          ) : role.source === "DEPLOYMENT" && deployment.answerWriter ? (
            <>
              Modelo del despliegue ·{" "}
              <code>{deployment.answerWriter.model}</code>
            </>
          ) : role.role === "ANSWER_WRITER" ? (
            "Respuestas desactivadas en este despliegue"
          ) : (
            "Desactivado: elija un modelo para empezar"
          )}
        </dd>
        <dt>Origen</dt>
        <dd>
          {role.source === "SPACE"
            ? "Elegido por este espacio"
            : role.source === "DEPLOYMENT"
              ? "Predeterminado del despliegue"
              : "Sin modelo asignado"}
        </dd>
      </dl>
      {role.residencyAllowed === false ? (
        <p className="settings-result is-error">
          La política del espacio exige procesar los textos en local, así que
          este modelo alojado no se usará. Elija un modelo local.
        </p>
      ) : null}

      <div className="settings-providers">
        <ProviderForm
          title="Modelo local (Ollama)"
          note={
            role.role === "SOURCE_SCREENING"
              ? "El texto no sale de este servidor. Medido en 60 documentos: un modelo local de 7B detectó 13 de 30 intentos; úselo solo si la política exige procesar en local."
              : "El texto no sale de este servidor. El modelo queda fijado por su huella."
          }
          spaceId={spaceId}
          role={role.role}
          providerKind="OLLAMA_LOCAL"
          returnTo={returnTo}
        >
          <label>
            Modelo
            <input
              name="model"
              required
              defaultValue={local?.model ?? ""}
              placeholder="qwen2.5:7b"
            />
          </label>
          <label>
            Digest del modelo
            <input
              name="modelDigest"
              required
              pattern="(sha256:)?[a-f0-9]{64}"
              defaultValue={local?.modelDigest ?? ""}
              placeholder="64 caracteres hexadecimales (ollama show --modelfile)"
            />
          </label>
          <label>
            Servidor local
            <select
              name="baseUrl"
              defaultValue={local?.baseUrl ?? "http://127.0.0.1:11434"}
            >
              <option value="http://127.0.0.1:11434">127.0.0.1:11434</option>
              <option value="http://127.0.0.1:11439">127.0.0.1:11439</option>
            </select>
          </label>
          <label>
            Tiempo máximo (segundos)
            <input
              name="timeoutSeconds"
              type="number"
              min={1}
              max={600}
              defaultValue={local?.timeoutMs ? local.timeoutMs / 1000 : ""}
              placeholder="18"
            />
          </label>
        </ProviderForm>

        {hostedAllowed && isReader ? (
          <ProviderForm
            title="Servidor externo permitido"
            note="Los pasajes que lee salen de este servidor. La dirección debe estar en la lista que permite el operador."
            spaceId={spaceId}
            role={role.role}
            providerKind="OPENAI_COMPATIBLE"
            returnTo={returnTo}
          >
            <label>
              Modelo
              <input
                name="model"
                required
                defaultValue={endpoint?.model ?? ""}
                placeholder="Nombre del modelo en ese servidor"
              />
            </label>
            <label>
              Dirección del servidor
              <input
                name="baseUrl"
                type="url"
                required
                pattern="https://.+"
                defaultValue={endpoint?.baseUrl ?? ""}
                placeholder="https://…"
              />
            </label>
            <label>
              Nombre de la variable con la clave
              <input
                name="credentialEnv"
                required
                pattern="AKP_[A-Z0-9_]+_API_KEY"
                defaultValue={endpoint?.credentialEnv ?? ""}
                placeholder="AKP_READER_API_KEY"
              />
            </label>
          </ProviderForm>
        ) : hostedAllowed ? (
          <ProviderForm
            title="Anthropic (alojado)"
            note={
              role.role !== "ANSWER_WRITER"
                ? "El texto completo de cada documento se envía al proveedor. Requiere que el operador defina la variable en el servidor."
                : "Los pasajes citados se envían al proveedor. Requiere que el operador defina la variable en el servidor."
            }
            spaceId={spaceId}
            role={role.role}
            providerKind="ANTHROPIC"
            returnTo={returnTo}
          >
            <label>
              Modelo
              <input
                name="model"
                required
                defaultValue={hosted?.model ?? ""}
                placeholder="ID del modelo en Anthropic"
              />
            </label>
            <label>
              Variable de credencial
              <input
                name="credentialEnv"
                pattern="ANTHROPIC_API_KEY|AKP_[A-Z0-9_]+_API_KEY"
                defaultValue={hosted?.credentialEnv ?? "ANTHROPIC_API_KEY"}
              />
            </label>
            <label>
              Esfuerzo
              <select name="effort" defaultValue={hosted?.effort ?? ""}>
                <option value="">Medio (predeterminado)</option>
                <option value="low">Bajo</option>
                <option value="medium">Medio</option>
                <option value="high">Alto</option>
              </select>
            </label>
          </ProviderForm>
        ) : (
          <div className="settings-provider">
            <h3>Modelo alojado</h3>
            <p className="settings-help">
              No disponible: la política de este espacio exige que los textos se
              procesen en local.
            </p>
          </div>
        )}
      </div>

      {current ? (
        <form action={resetModelRole} className="settings-reset">
          <input type="hidden" name="spaceId" value={spaceId} />
          <input type="hidden" name="role" value={role.role} />
          <input type="hidden" name="returnTo" value={returnTo ?? ""} />
          <button type="submit" className="settings-secondary">
            Volver al modelo del despliegue
          </button>
        </form>
      ) : null}
    </section>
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
    <form action={saveModelRole} className="settings-provider">
      <h3>{title}</h3>
      <p className="settings-help">{note}</p>
      <input type="hidden" name="spaceId" value={spaceId} />
      <input type="hidden" name="role" value={role} />
      <input type="hidden" name="returnTo" value={returnTo ?? ""} />
      <input type="hidden" name="providerKind" value={providerKind} />
      {children}
      <div className="settings-actions">
        <button type="submit">Usar este modelo</button>
        <button
          type="submit"
          formAction={verifyModelRole}
          className="settings-secondary"
        >
          Verificar
        </button>
      </div>
    </form>
  );
}
