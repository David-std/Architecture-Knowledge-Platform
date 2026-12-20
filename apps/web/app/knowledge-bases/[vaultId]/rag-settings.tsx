import { akp, akpOptional } from "../../../lib/api";
import {
  MODEL_ROLE_INFO,
  isSuccessCode,
  resultMessage,
  type ModelRoleView,
  type ModelRolesResponse,
  type RetrievalCapabilities,
  type RetrievalSettingsView,
} from "../../../lib/settings";
import { RoleSection } from "../../admin/models/role-section";
import { reindexVault } from "./actions";
import { RagSettingsForm } from "./rag-settings-form";

/**
 * The knowledge base's settings tab: its own settings, the models its space
 * assigns to each task, and what the deployment fixes with the reason.
 */
export async function RagSettings({
  vault,
  result,
}: {
  vault: { id: string; space_id: string };
  result: string | undefined;
}) {
  const [view, models] = await Promise.all([
    akp<RetrievalSettingsView>(
      `/v1/vaults/${encodeURIComponent(vault.id)}/retrieval-settings`,
    ),
    akpOptional<ModelRolesResponse>(
      `/v1/spaces/${encodeURIComponent(vault.space_id)}/model-roles`,
    ),
  ]);
  const message = resultMessage(result);
  return (
    <section aria-label="Configuración" className="settings-page">
      <p className="kb-help">
        Cómo busca y responde esta base, paso a paso. Un campo en «Del
        despliegue» usa el valor general del servidor. Solo un administrador de
        toda la base puede guardar o probar cambios, y cada cambio guardado
        queda en la auditoría.
      </p>
      {message ? (
        <p
          role="status"
          className={
            isSuccessCode(result)
              ? "settings-result is-ok"
              : "settings-result is-error"
          }
        >
          {message}
        </p>
      ) : null}
      <RagSettingsForm
        // A saved change starts a new form; a failed save keeps the edits.
        key={JSON.stringify(view.settings)}
        vaultId={vault.id}
        hostedAllowed={models?.modelResidency === "EXTERNAL_ALLOWED"}
        {...view}
      />
      <section className="settings-section" aria-labelledby="reindexar">
        <h2 id="reindexar">Índice</h2>
        <p className="settings-help">
          Necesario después de guardar otro modelo de embeddings. El índice
          nuevo se construye junto al actual y lo sustituye cuando está
          completo.
        </p>
        <form action={reindexVault} className="settings-actions">
          <input type="hidden" name="vaultId" value={vault.id} />
          <input type="hidden" name="spaceId" value={vault.space_id} />
          <button type="submit" className="settings-secondary">
            Reindexar esta base
          </button>
        </form>
      </section>
      <section className="settings-section" aria-labelledby="modelos-espacio">
        <h2 id="modelos-espacio">Modelo de cada tarea</h2>
        <p className="settings-help">
          Se eligen para todo el espacio: un cambio aquí afecta a todas sus
          bases y se guarda por separado de los ajustes de arriba.
        </p>
        {models ? (
          models.roles.map((role) => (
            <details key={role.role} className="rag-role">
              <summary>{roleSummary(role, models)}</summary>
              <RoleSection
                spaceId={models.spaceId}
                role={role}
                deployment={models.deployment}
                hostedAllowed={models.modelResidency === "EXTERNAL_ALLOWED"}
                returnTo={`/knowledge-bases/${vault.id}`}
              />
            </details>
          ))
        ) : (
          <p className="settings-empty">
            Tu cuenta no puede ver los modelos de este espacio.
          </p>
        )}
      </section>
      <DeploymentSettings
        capabilities={view.capabilities}
        residency={models?.modelResidency ?? null}
      />
    </section>
  );
}

export function roleSummary(
  role: ModelRoleView,
  models: Pick<ModelRolesResponse, "deployment">,
): string {
  const deployed =
    role.role === "ANSWER_WRITER"
      ? models.deployment.answerWriter?.model
      : role.role === "EVIDENCE_READER"
        ? models.deployment.evidenceReader?.model
        : undefined;
  const model =
    role.setting?.model ??
    (role.source === "DEPLOYMENT" && deployed
      ? `${deployed} (del despliegue)`
      : "desactivado");
  return `${MODEL_ROLE_INFO[role.role]?.label ?? role.role}: ${model}`;
}

const ADMISSION_LABELS: Record<
  RetrievalCapabilities["deployment"]["admissionMode"],
  string
> = {
  DETERMINISTIC: "Reglas fijas, sin modelo",
  SHADOW: "Reglas fijas; un modelo opina sin decidir",
  ENFORCE: "Reglas fijas y un modelo que puede rechazar",
  LAYERED: "Solo lo que confirma el Lector",
};

const yesNo = (value: boolean) => (value ? "Sí" : "No");

/** Values no knowledge base can change, each with the reason. */
export function DeploymentSettings({
  capabilities,
  residency,
}: {
  capabilities: RetrievalCapabilities;
  residency: ModelRolesResponse["modelResidency"];
}) {
  const { deployment } = capabilities;
  const rows: Array<[name: string, value: string, reason: string]> = [
    [
      "Búsqueda por significado",
      deployment.vectorSearch ? "Activada" : "Desactivada",
      "Carga el modelo de embeddings en el servidor para todas las bases.",
    ],
    [
      "Reordenador cargado",
      yesNo(capabilities.rerankAvailable),
      "El modelo ocupa memoria del servidor. Si está cargado, cada base decide si lo usa.",
    ],
    [
      "Traductor de preguntas",
      deployment.queryTransform
        ? (deployment.queryTransform.model ?? "Sin modelo: divide la pregunta")
        : "No disponible",
      "Recibe el texto de las preguntas en una dirección y con una clave que solo el operador conoce. Cada base decide cuándo se usa.",
    ],
    [
      "Cómo se admiten los pasajes",
      ADMISSION_LABELS[deployment.admissionMode],
      "Es la barrera que impide responder sin evidencia: no se puede relajar en una sola base.",
    ],
    ...(deployment.reader
      ? ([
          [
            "El Lector confirma cada cita",
            yesNo(deployment.reader.confirmQuote),
            "Forma parte de la misma barrera.",
          ],
          [
            "Tiempo máximo para admitir",
            `${deployment.reader.admissionTimeoutMs / 1000} s`,
            "Debe terminar antes de que caduque la petición al servidor.",
          ],
        ] as Array<[string, string, string]>)
      : []),
    [
      "Respuestas redactadas",
      deployment.answer.enabled ? "Activadas" : "Desactivadas",
      "Abre una función del servidor y necesita un modelo redactor.",
    ],
    [
      "Búsqueda en imágenes de página",
      deployment.visualPages ? "Activada" : "Desactivada",
      "Necesita otro modelo y procesar las páginas al ingerirlas.",
    ],
    [
      "Fragmentos por documento en cada búsqueda",
      deployment.maxUnitsPerDocument === null
        ? "Sin límite"
        : String(deployment.maxUnitsPerDocument),
      "Ajuste experimental: no hay pruebas suficientes para ofrecerlo por base.",
    ],
    [
      "Dónde se pueden procesar los textos",
      residency === "EXTERNAL_ALLOWED"
        ? "También en servidores externos"
        : residency === null
          ? "No visible para tu cuenta"
          : "Solo en local",
      "Es una política del espacio. Los servidores externos permitidos los fija el operador.",
    ],
  ];
  return (
    <section className="settings-section" aria-labelledby="fijo-despliegue">
      <h2 id="fijo-despliegue">Fijado fuera de esta base</h2>
      <p className="settings-help">
        Valores en uso que solo cambia quien administra el servidor o el
        espacio.
      </p>
      <div
        className="rag-table"
        role="region"
        aria-labelledby="fijo-despliegue"
        tabIndex={0}
      >
        <table className="kb-table">
          <thead>
            <tr>
              <th scope="col">Ajuste</th>
              <th scope="col">Valor</th>
              <th scope="col">Por qué no se cambia aquí</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([name, value, reason]) => (
              <tr key={name}>
                <th scope="row">{name}</th>
                <td>{value}</td>
                <td>{reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
