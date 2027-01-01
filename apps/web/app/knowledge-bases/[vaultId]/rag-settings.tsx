import Link from "next/link";
import { t } from "../../../lib/i18n";
import { Notice, Section } from "../../components/ui";
import { akp, akpOptional } from "../../../lib/api";
import {
  MODEL_ROLE_INFO,
  isSuccessCode,
  resultMessage,
  modelsFor,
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
 * The knowledge base's settings tab: how it searches and answers, and its
 * index. The models are of the whole space and are chosen in one place.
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
  const installed = modelsFor("VECTORS", local?.models ?? []);
  const message = resultMessage(result);
  return (
    <>
      {message ? (
        <Notice tone={isSuccessCode(result) ? "ok" : "critical"} role="status">
          <p>{message}</p>
          {result === "SAVED_REINDEX_REQUIRED" ? (
            <form action={reindexVault}>
              <input type="hidden" name="vaultId" value={vault.id} />
              <input type="hidden" name="spaceId" value={vault.space_id} />
              <button type="submit">{t("Reindexar esta base")}</button>
            </form>
          ) : null}
        </Notice>
      ) : null}
      <RagSettingsForm
        // A saved change starts a new form; a failed save keeps the edits.
        key={JSON.stringify([view.settings, view.serviceKeys])}
        vaultId={vault.id}
        // Back where the change was made.
        opensAt={
          result === "SAVED_REINDEX_REQUIRED"
            ? "ajustes-significado"
            : "ajustes-partida"
        }
        installed={installed}
        services={models?.searchServices ?? { embedding: [], rerank: [] }}
        // Only who administers the space sees its models: no warning to others.
        translates={
          !models ||
          Boolean(
            view.capabilities.deployment.queryTransform ??
            models.roles.find(({ role }) => role === "QUERY_TRANSLATOR")
              ?.setting,
          )
        }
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
        <form action={reindexVault} className="actions">
          <input type="hidden" name="vaultId" value={vault.id} />
          <input type="hidden" name="spaceId" value={vault.space_id} />
          <button type="submit">{t("Reindexar esta base")}</button>
          <Link
            className="button"
            href={`/admin/models?space=${vault.space_id}`}
          >
            {t("Elegir modelos")}
          </Link>
        </form>
      </Section>
    </>
  );
}
