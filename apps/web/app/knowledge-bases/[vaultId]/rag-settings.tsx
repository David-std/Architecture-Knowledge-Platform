import { localized, t } from "../../../lib/i18n";
import { Notice, Section } from "../../components/ui";
import { akp, akpOptional } from "../../../lib/api";
import {
  MODEL_ROLE_INFO,
  isSuccessCode,
  resultMessage,
  type LocalModel,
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
  const [view, models, local] = await Promise.all([
    akp<RetrievalSettingsView>(
      `/v1/vaults/${encodeURIComponent(vault.id)}/retrieval-settings`,
    ),
    akpOptional<ModelRolesResponse>(
      `/v1/spaces/${encodeURIComponent(vault.space_id)}/model-roles`,
    ),
    akpOptional<{ models: LocalModel[] }>(
      `/v1/spaces/${encodeURIComponent(vault.space_id)}/local-models`,
    ),
  ]);
  const installed = local?.models ?? [];
  const message = resultMessage(result);
  return (
    <>
      {message ? (
        <Notice tone={isSuccessCode(result) ? "ok" : "critical"} role="status">
          <p>{message}</p>
        </Notice>
      ) : null}
      <RagSettingsForm
        // A saved change starts a new form; a failed save keeps the edits.
        key={JSON.stringify(view.settings)}
        vaultId={vault.id}
        installed={installed}
        hostedAllowed={models?.modelResidency === "EXTERNAL_ALLOWED"}
        {...view}
      />
      <Section
        id="reindexar"
        title={t("Rehacer el índice")}
        help={t(
          "Hace falta después de guardar otro modelo de embeddings. El índice nuevo se construye junto al actual y lo sustituye cuando está completo: mientras tanto se puede seguir buscando.",
        )}
      >
        <form action={reindexVault} className="section-body">
          <input type="hidden" name="vaultId" value={vault.id} />
          <input type="hidden" name="spaceId" value={vault.space_id} />
          <button type="submit">{t("Reindexar esta base")}</button>
        </form>
      </Section>
      <Section
        id="modelos-espacio"
        title={t("Modelo de cada tarea")}
        help={t(
          "Se eligen para todo el espacio: un cambio aquí afecta a todas sus bases y se guarda por separado de los ajustes de arriba.",
        )}
      >
        {models ? (
          models.roles.map((role) => (
            <details key={role.role} className="role">
              <summary>{roleSummary(role, models)}</summary>
              <RoleSection
                spaceId={models.spaceId}
                role={role}
                deployment={models.deployment}
                installed={installed}
                hostedAllowed={models.modelResidency === "EXTERNAL_ALLOWED"}
                returnTo={`/knowledge-bases/${vault.id}`}
              />
            </details>
          ))
        ) : (
          <p className="muted">
            {t("Tu cuenta no puede ver los modelos de este espacio.")}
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
      ? t`${deployed} (del servidor)`
      : t("desactivado"));
  return `${MODEL_ROLE_INFO[role.role]?.label ?? role.role}: ${model}`;
}

const ADMISSION_LABELS: Record<
  RetrievalCapabilities["deployment"]["admissionMode"],
  string
> = localized(() => ({
  DETERMINISTIC: t("Reglas fijas, sin modelo"),
  SHADOW: t("Reglas fijas; un modelo opina sin decidir"),
  ENFORCE: t("Reglas fijas y un modelo que puede rechazar"),
  LAYERED: t("Solo lo que confirma el Lector"),
}));

const yesNo = (value: boolean) => (value ? t("Sí") : t("No"));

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
      t("Búsqueda por significado"),
      deployment.vectorSearch ? t("Activada") : t("Desactivada"),
      t("Carga el modelo de embeddings en el servidor para todas las bases."),
    ],
    [
      t("Reordenador cargado"),
      yesNo(capabilities.rerankAvailable),
      t(
        "El modelo ocupa memoria del servidor. Si está cargado, cada base decide si lo usa.",
      ),
    ],
    [
      t("Traductor de preguntas"),
      deployment.queryTransform
        ? (deployment.queryTransform.model ??
          t("Sin modelo: divide la pregunta"))
        : t("No disponible"),
      t(
        "Recibe el texto de las preguntas en una dirección y con una clave que solo el operador conoce. Cada base decide cuándo se usa.",
      ),
    ],
    [
      t("Cómo se admiten los pasajes"),
      ADMISSION_LABELS[deployment.admissionMode],
      t(
        "Es la barrera que impide responder sin evidencia: no se puede relajar en una sola base.",
      ),
    ],
    ...(deployment.reader
      ? ([
          [
            t("El Lector confirma cada cita"),
            yesNo(deployment.reader.confirmQuote),
            t("Forma parte de la misma barrera."),
          ],
          [
            t("Tiempo máximo para admitir"),
            `${deployment.reader.admissionTimeoutMs / 1000} s`,
            t("Debe terminar antes de que caduque la petición al servidor."),
          ],
        ] as Array<[string, string, string]>)
      : []),
    [
      t("Respuestas redactadas"),
      deployment.answer.enabled ? t("Activadas") : t("Desactivadas"),
      t("Abre una función del servidor y necesita un modelo redactor."),
    ],
    [
      t("Búsqueda en imágenes de página"),
      deployment.visualPages ? t("Activada") : t("Desactivada"),
      t("Necesita otro modelo y procesar las páginas al ingerirlas."),
    ],
    [
      t("Fragmentos por documento en cada búsqueda"),
      deployment.maxUnitsPerDocument === null
        ? t("Sin límite")
        : String(deployment.maxUnitsPerDocument),
      t(
        "Ajuste experimental: no hay pruebas suficientes para ofrecerlo por base.",
      ),
    ],
    [
      t("Dónde se pueden procesar los textos"),
      residency === "EXTERNAL_ALLOWED"
        ? t("También en servidores externos")
        : residency === null
          ? t("No visible para tu cuenta")
          : t("Solo en local"),
      t(
        "Es una política del espacio. Los servidores externos permitidos los fija el operador.",
      ),
    ],
  ];
  return (
    <Section
      id="fijo-despliegue"
      title={t("Lo que no se cambia aquí")}
      help={t(
        "Valores en uso que solo cambia quien administra el servidor o el espacio.",
      )}
    >
      <table className="stack-table">
        <thead>
          <tr>
            <th scope="col">{t("Ajuste")}</th>
            <th scope="col">{t("Valor")}</th>
            <th scope="col">{t("Por qué no se cambia aquí")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, value, reason]) => (
            <tr key={name}>
              <td data-label={t("Ajuste")}>
                <strong>{name}</strong>
              </td>
              <td data-label={t("Valor")}>{value}</td>
              <td data-label={t("Por qué no se cambia aquí")}>{reason}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  );
}
