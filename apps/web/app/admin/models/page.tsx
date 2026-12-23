import { t } from "../../../lib/i18n";
import Link from "next/link";
import { akp, akpOptional } from "../../../lib/api";
import {
  isSuccessCode,
  resultMessage,
  type LocalModel,
  type ModelRolesResponse,
} from "../../../lib/settings";
import { Empty, Notice, PageHeader } from "../../components/ui";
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
    return names.length ? names.join(", ") : t`Espacio ${id.slice(0, 8)}`;
  };
  const view = spaceId
    ? await akpOptional<ModelRolesResponse>(
        `/v1/spaces/${encodeURIComponent(spaceId)}/model-roles`,
      )
    : null;
  const installed = spaceId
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
        state={
          spaceIds.length > 1 ? (
            <nav className="base-switcher" aria-label={t("Espacios")}>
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
          ) : spaceId ? (
            <span>
              {t("Bases de este espacio: ")}
              {spaceName(spaceId)}
            </span>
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
        <Empty>
          {t(
            "Tu cuenta no puede ver los modelos de ningún espacio. Los elige quien administra el equipo.",
          )}
        </Empty>
      ) : (
        <div className="section model-list">
          {view.roles.map((role) => (
            <RoleSection
              key={role.role}
              spaceId={view.spaceId}
              role={role}
              deployment={view.deployment}
              installed={installed.models}
              hostedAllowed={view.modelResidency === "EXTERNAL_ALLOWED"}
            />
          ))}
        </div>
      )}
    </main>
  );
}
