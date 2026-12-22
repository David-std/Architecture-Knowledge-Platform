import Link from "next/link";
import { akp, akpOptional } from "../../../lib/api";
import {
  isSuccessCode,
  resultMessage,
  type ModelRolesResponse,
} from "../../../lib/settings";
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
            hostedAllowed={view.modelResidency === "EXTERNAL_ALLOWED"}
          />
        ))
      )}

      <section className="settings-section" aria-labelledby="fixed-roles">
        <h2 id="fixed-roles">Fijados por el despliegue</h2>
        <p className="settings-help">
          El reordenador y el extractor de documentos se configuran al
          desplegar. El modelo de embeddings y el resto de la recuperación se
          eligen en cada base, en su pestaña{" "}
          <Link href="/knowledge-bases">Configuración</Link>.
        </p>
      </section>
    </main>
  );
}
