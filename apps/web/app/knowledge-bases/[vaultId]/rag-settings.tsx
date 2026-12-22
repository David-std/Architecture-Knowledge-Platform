import { Notice, Section } from "../../components/ui";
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
    <>
      <p>
        Cómo busca y responde esta base, paso a paso. «Valor del servidor»
        significa que la base usa el ajuste general. Solo un administrador de
        toda la base puede probar o guardar cambios, y cada cambio guardado
        queda en la auditoría.
      </p>
      {message ? (
        <Notice tone={isSuccessCode(result) ? "ok" : "critical"} role="status">
          <p>{message}</p>
        </Notice>
      ) : null}
      <RagSettingsForm
        // A saved change starts a new form; a failed save keeps the edits.
        key={JSON.stringify(view.settings)}
        vaultId={vault.id}
        hostedAllowed={models?.modelResidency === "EXTERNAL_ALLOWED"}
        {...view}
      />
      <Section
        id="reindexar"
        title="Rehacer el índice"
        description="Hace falta después de guardar otro modelo de embeddings. El índice nuevo se construye junto al actual y lo sustituye cuando está completo: mientras tanto se puede seguir buscando."
      >
        <form action={reindexVault} className="section-body">
          <input type="hidden" name="vaultId" value={vault.id} />
          <input type="hidden" name="spaceId" value={vault.space_id} />
          <button type="submit">Reindexar esta base</button>
        </form>
      </Section>
      <Section
        id="modelos-espacio"
        title="Modelo de cada tarea"
        description="Se eligen para todo el espacio: un cambio aquí afecta a todas sus bases y se guarda por separado de los ajustes de arriba."
      >
        {models ? (
          models.roles.map((role) => (
            <details key={role.role} className="role">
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
          <p className="muted">
            Tu cuenta no puede ver los modelos de este espacio.
          </p>
        )}
      </Section>
      <DeploymentSettings
        capabilities={view.capabilities}
        residency={models?.modelResidency ?? null}
      />
    </>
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
      ? `${deployed} (del servidor)`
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
    <Section
      id="fijo-despliegue"
      title="Lo que no se cambia aquí"
      description="Valores en uso que solo cambia quien administra el servidor o el espacio."
    >
      <table className="stack-table">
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
              <td data-label="Ajuste">
                <strong>{name}</strong>
              </td>
              <td data-label="Valor">{value}</td>
              <td data-label="Por qué no se cambia aquí">{reason}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  );
}
