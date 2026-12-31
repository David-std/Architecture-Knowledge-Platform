import { can } from "../../../lib/can";
import { NoAccess } from "../../components/if-may";
import { t } from "../../../lib/i18n";
import { akp, akpOptional, akpVaults } from "../../../lib/api";
import {
  isSuccessCode,
  resultMessage,
  type LocalModel,
  type ModelRolesResponse,
} from "../../../lib/settings";
import { Empty, Notice, PageHeader } from "../../components/ui";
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
          <EveryTask view={view} installed={installed.models} />
          {view.paidCalls &&
          view.roles.some(
            ({ setting }) =>
              setting?.providerKind === "ANTHROPIC" ||
              setting?.providerKind === "OPENAI_COMPATIBLE",
          ) ? (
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
                  installed={installed.models}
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
