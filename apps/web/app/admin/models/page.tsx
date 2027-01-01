import { can } from "../../../lib/can";
import { NoAccess } from "../../components/if-may";
import { t } from "../../../lib/i18n";
import { akp, akpOptional, akpVaults } from "../../../lib/api";
import { timeAgo } from "../../../lib/labels";
import Link from "next/link";
import {
  SEARCH_TASK_LABELS,
  isSuccessCode,
  modelFailure,
  resultMessage,
  modelsFor,
  type LocalModel,
  type ModelRolesResponse,
} from "../../../lib/settings";
import { Empty, Notice, PageHeader, Status } from "../../components/ui";
import { BaseSwitcher } from "../base-switcher";
import { Field } from "../../components/field";
import { savePaidLimit } from "./actions";
import { EveryTask } from "./everything";
import { RoleSection } from "./role-section";

interface Vault {
  id: string;
  space_id: string;
  name: string;
}

export default async function ModelsPage({
  searchParams,
}: {
  searchParams: Promise<{ space?: string; role?: string; result?: string }>;
}) {
  const query = await searchParams;
  const [{ actor }, { vaults, chosen }, mine] = await Promise.all([
    akp<{ actor: { spaceIds: string[]; roles: string[] } | null }>(
      "/v1/auth/session",
    ),
    akpVaults<Vault>(),
    akpOptional<{
      organizations: Array<{ spaces: Array<{ id: string; name: string }> }>;
    }>("/v1/organizations"),
  ]);
  const named = new Map(
    (mine?.organizations ?? []).flatMap(({ spaces }) =>
      spaces.map(({ id, name }) => [id, name] as const),
    ),
  );
  // With none chosen, the one that the menu shows.
  const shown = vaults.find(({ id }) => id === chosen) ?? vaults[0];
  const spaceIds = actor?.spaceIds ?? [];
  const spaceId = spaceIds.includes(query.space ?? "")
    ? query.space!
    : (spaceIds.find((id) => id === shown?.space_id) ?? spaceIds[0]);
  const spaceName = (id: string) => {
    const names = vaults.filter((v) => v.space_id === id).map((v) => v.name);
    return names.length
      ? names.join(", ")
      : (named.get(id) ?? t`Espacio ${id.slice(0, 8)}`);
  };
  const administers = await can("admin", spaceId);
  const view =
    administers && spaceId
      ? await akpOptional<ModelRolesResponse>(
          `/v1/spaces/${encodeURIComponent(spaceId)}/model-roles`,
        )
      : null;
  const installed =
    administers && spaceId
      ? ((await akpOptional<{ models: LocalModel[] }>(
          `/v1/spaces/${encodeURIComponent(spaceId)}/local-models`,
        )) ?? { models: [] })
      : { models: [] };
  const writers = modelsFor("WRITING", installed.models);
  const inBases = view?.searchServices?.inUse ?? [];
  const message = resultMessage(query.result);

  return (
    <main className="admin-page">
      <PageHeader
        title={t("Modelos")}
        help={t(
          "Qué modelo de inteligencia artificial hace cada tarea. Un cambio afecta a todas las bases del espacio.",
        )}
        actions={
          spaceId ? (
            <BaseSwitcher
              label={t("Bases")}
              name="space"
              bases={spaceIds.map((id) => ({ id, name: spaceName(id) }))}
              selected={{ id: spaceId, name: spaceName(spaceId) }}
              path="/admin/models"
            />
          ) : null
        }
      />

      {message ? (
        <Notice
          tone={isSuccessCode(query.result) ? "ok" : "critical"}
          role="status"
        >
          <p>{message}</p>
        </Notice>
      ) : null}

      {!view ? (
        <NoAccess scene="workshop">
          {t("Aquí entra quien administra todo el espacio.")}
        </NoAccess>
      ) : (
        <>
          <EveryTask view={view} installed={writers} />
          {view.paidCalls &&
          (inBases.length ||
            view.roles.some(
              ({ setting }) =>
                setting?.providerKind === "ANTHROPIC" ||
                setting?.providerKind === "OPENAI_COMPATIBLE",
            )) ? (
            <form action={savePaidLimit} className="box paid-limit">
              <input type="hidden" name="spaceId" value={view.spaceId} />
              <p>
                <strong>{t("Modelos de pago")}</strong>
                <span className="muted">
                  {view.paidCalls.limit === null
                    ? t`${view.paidCalls.calls} llamadas este mes, sin límite`
                    : t`${view.paidCalls.calls} de ${view.paidCalls.limit} llamadas este mes`}
                </span>
              </p>
              <Field
                label={t("Límite de llamadas al mes")}
                help={t(
                  "AKP no sabe cuánto cobra cada servicio, así que cuenta llamadas. Al llegar al límite, esas tareas esperan al mes siguiente. Vacío: sin límite.",
                )}
              >
                <input
                  name="limit"
                  type="number"
                  min={0}
                  max={10000000}
                  defaultValue={view.paidCalls.limit ?? ""}
                  placeholder={t("Sin límite")}
                />
              </Field>
              <button type="submit">{t("Guardar")}</button>
            </form>
          ) : null}
          {inBases.length ? (
            <section className="section" aria-labelledby="en-las-bases">
              <h2 id="en-las-bases">{t("En la búsqueda de las bases")}</h2>
              <div className="boxes model-list">
                {inBases.map((use) => (
                  <section
                    className="box model-role"
                    key={`${use.vaultId}:${use.role}`}
                  >
                    <h3>
                      {use.vaultName}: {SEARCH_TASK_LABELS[use.role]}
                    </h3>
                    <div className="model-control">
                      <p className="model-state">
                        {t("En uso: ")}
                        <strong>{use.model}</strong>
                        <Status
                          tone={
                            use.failing
                              ? "attention"
                              : use.lastOkAt
                                ? "ok"
                                : "quiet"
                          }
                        >
                          {use.failing
                            ? t`No la hace: ${modelFailure(use.lastError)}.`
                            : use.lastOkAt
                              ? t`Trabajó bien ${timeAgo(use.lastOkAt)}.`
                              : t("Todavía no ha tenido trabajo.")}
                        </Status>
                      </p>
                      <Link
                        href={`/knowledge-bases/${use.vaultId}?tab=settings`}
                      >
                        {t("Cambiar de modelo")}
                      </Link>
                    </div>
                  </section>
                ))}
              </div>
            </section>
          ) : null}
          <section className="section" aria-labelledby="por-tarea">
            <h2 id="por-tarea">{t("Por tarea")}</h2>
            <div className="boxes model-list">
              {view.roles.map((role) => (
                <RoleSection
                  key={role.role}
                  spaceId={view.spaceId}
                  role={role}
                  byAssistant={view.roles.some(
                    ({ setting }) => setting?.providerKind === "ASSISTANT",
                  )}
                  deployment={view.deployment}
                  services={view.services}
                  installed={writers}
                  hostedAllowed={view.modelResidency === "EXTERNAL_ALLOWED"}
                />
              ))}
            </div>
          </section>
        </>
      )}
    </main>
  );
}
