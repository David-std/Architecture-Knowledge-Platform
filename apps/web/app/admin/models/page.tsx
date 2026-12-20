import Link from "next/link";
import { akp, akpOptional } from "../../../lib/api";
import {
  MODEL_ROLE_INFO,
  isSuccessCode,
  providerLabel,
  resultMessage,
  type ModelRoleSetting,
  type ModelRoleView,
} from "../../../lib/settings";
import { resetModelRole, saveModelRole, verifyModelRole } from "./actions";

interface Vault {
  id: string;
  space_id: string;
  name: string;
}

interface ModelRolesResponse {
  spaceId: string;
  modelResidency: "LOCAL_ONLY" | "ORG_APPROVED" | "EXTERNAL_ALLOWED" | null;
  roles: ModelRoleView[];
  deployment: {
    answerWriter: { id: string; model: string } | null;
    evidenceReader?: { model: string } | null;
  };
}

export default async function ModelsPage({
  searchParams,
}: {
  searchParams: Promise<{ space?: string; role?: string; result?: string }>;
}) {
  const query = await searchParams;
  const [{ actor }, { vaults }] = await Promise.all([
    akp<{ actor: { spaceIds: string[]; roles: string[] } | null }>(
      "/v1/auth/session",
    ),
    akp<{ vaults: Vault[] }>("/v1/vaults"),
  ]);
  const spaceIds = actor?.spaceIds ?? [];
  const spaceId = spaceIds.includes(query.space ?? "")
    ? query.space!
    : spaceIds[0];
  const spaceName = (id: string) => {
    const names = vaults.filter((v) => v.space_id === id).map((v) => v.name);
    return names.length ? names.join(", ") : `Espacio ${id.slice(0, 8)}`;
  };
  const view = spaceId
    ? await akpOptional<ModelRolesResponse>(
        `/v1/spaces/${encodeURIComponent(spaceId)}/model-roles`,
      )
    : null;
  const message = resultMessage(query.result);

  return (
    <main id="main-content" className="settings-page">
      <header className="settings-header">
        <h1>Modelos</h1>
        <p>
          Qué proveedor y modelo usa cada equipo para cada tarea. Las claves
          nunca se guardan aquí: se indica el nombre de la variable de entorno
          del servidor que la contiene.
        </p>
      </header>

      {spaceIds.length > 1 ? (
        <nav className="settings-spaces" aria-label="Espacios">
          {spaceIds.map((id) => (
            <Link
              key={id}
              href={`/admin/models?space=${encodeURIComponent(id)}`}
              aria-current={id === spaceId ? "page" : undefined}
            >
              {spaceName(id)}
            </Link>
          ))}
        </nav>
      ) : null}

      {message ? (
        <p
          role="status"
          className={
            isSuccessCode(query.result)
              ? "settings-result is-ok"
              : "settings-result is-error"
          }
        >
          {message}
        </p>
      ) : null}

      {!view ? (
        <p className="settings-empty">
          No hay espacios visibles para su cuenta.
        </p>
      ) : (
        view.roles.map((role) => (
          <RoleSection
            key={role.role}
            spaceId={view.spaceId}
            role={role}
            deployment={view.deployment}
            hostedAllowed={
              view.modelResidency === "EXTERNAL_ALLOWED" &&
              // A hosted Reader is an allowed OPENAI_COMPATIBLE endpoint, set
              // through the API; this form offers Anthropic only.
              role.role !== "EVIDENCE_READER"
            }
          />
        ))
      )}

      <section className="settings-section" aria-labelledby="fixed-roles">
        <h2 id="fixed-roles">Fijados por el despliegue</h2>
        <p className="settings-help">
          Los embeddings, el reranker y el extractor de documentos se configuran
          al desplegar, porque cambiarlos exige reindexar. El comportamiento de
          recuperación de cada base se ajusta en su pestaña{" "}
          <Link href="/knowledge-bases">Configuración</Link>.
        </p>
      </section>
    </main>
  );
}

function RoleSection({
  spaceId,
  role,
  deployment,
  hostedAllowed,
}: {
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
              {current.providerKind === "ANTHROPIC" ? (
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

        {hostedAllowed ? (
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
            <h3>Anthropic (alojado)</h3>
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
  children,
}: {
  title: string;
  note: string;
  spaceId: string;
  role: string;
  providerKind: ModelRoleSetting["providerKind"];
  children: React.ReactNode;
}) {
  return (
    <form action={saveModelRole} className="settings-provider">
      <h3>{title}</h3>
      <p className="settings-help">{note}</p>
      <input type="hidden" name="spaceId" value={spaceId} />
      <input type="hidden" name="role" value={role} />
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
