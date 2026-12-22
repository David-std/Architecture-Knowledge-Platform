import { akp } from "../../../lib/api";
import { dateTimeLabel } from "../../../lib/labels";
import {
  Empty,
  PageHeader,
  Section,
  Status,
  TechDetails,
} from "../../components/ui";
import { BaseSwitcher, NO_BASES } from "../base-switcher";
import { Facts } from "../../components/ui";
import { ItemRow } from "../item-row";
import { COMPATIBILITY, PROFILE_STATUS } from "./labels";

type Vault = {
  id: string;
  space_id: string;
  vault_key: string;
  name: string;
};

type ProfileRevision = {
  id: string;
  profile_id: string;
  version: string;
  profile_hash: string;
  status: string;
  compatibility_class: string | null;
  supersedes_revision_id: string | null;
  affected_document_count: number | null;
  corpus_revision: string | null;
  latest_dry_run_id: string | null;
  created_at: string;
};

type ProfilesResponse = {
  active: {
    source: "DURABLE_REVISION" | "V03_DEFAULT";
    revisionId: string | null;
    profileId: string;
    version: string;
    profileHash: string;
    status: string;
  };
  revisions: ProfileRevision[];
};

const DESCRIPTION =
  "Un perfil define qué tipos de conocimiento admite una base y cómo se revisan. Aquí se consulta; esta página no lo cambia.";

/** What is still needed before a revision takes effect. */
function nextStep(revision: ProfileRevision): string | null {
  if (["ACTIVE", "SUPERSEDED", "RETIRED"].includes(revision.status))
    return null;
  if (!revision.compatibility_class)
    return "Falta ensayarlo para saber a cuántos documentos afecta.";
  if (revision.compatibility_class !== "NON_BREAKING")
    return "Hay que revisarlo y adaptar los documentos antes de activarlo.";
  return revision.status === "VALIDATED" ? "Solo falta activarlo." : null;
}

export default async function ProfilesPage({
  searchParams,
}: {
  searchParams: Promise<{ vaultId?: string }>;
}) {
  const query = await searchParams;
  const vaultResponse = await akp<{ vaults: Vault[] }>("/v1/vaults");
  const selected =
    vaultResponse.vaults.find((vault) => vault.id === query.vaultId) ??
    vaultResponse.vaults[0];

  if (!selected) {
    return (
      <main className="admin-page">
        <PageHeader title="Perfiles" description={DESCRIPTION} />
        <Empty>{NO_BASES}</Empty>
      </main>
    );
  }

  const params = new URLSearchParams({
    spaceId: selected.space_id,
    vaultId: selected.id,
  });
  const { active, revisions } = await akp<ProfilesResponse>(
    `/v1/schema/profiles?${params.toString()}`,
  );
  const pending = revisions.filter((revision) =>
    ["DRAFT", "VALIDATED", "REVIEW_REQUIRED"].includes(revision.status),
  );
  const builtIn = active.source === "V03_DEFAULT";

  return (
    <main className="admin-page">
      <PageHeader
        title="Perfiles"
        description={DESCRIPTION}
        state={
          <>
            <BaseSwitcher
              bases={vaultResponse.vaults}
              selected={selected}
              path="/admin/profiles"
            />
          </>
        }
      />

      <Section id="profile-active" title="Configuración en uso">
        <div className="setting">
          <div>
            <h3>Perfil de la base</h3>
            <p>
              {builtIn
                ? "La base no tiene un perfil propio, así que usa el que trae AKP para bases existentes."
                : "Se aplica a todo lo que se procesa y revisa en esta base."}
            </p>
          </div>
          <div>
            <p className="setting-value">
              <strong>
                {builtIn
                  ? "Perfil incluido en AKP"
                  : `${active.profileId}, versión ${active.version}`}
              </strong>
              <Status tone="ok">En uso</Status>
            </p>
            <TechDetails
              items={[
                ["Perfil", active.profileId],
                ["Versión", active.version],
                ["Origen", active.source],
                ["Estado", active.status],
                ["Huella", active.profileHash],
                ["Revisión", active.revisionId],
                ["Clave de la base", selected.vault_key],
              ]}
            />
          </div>
        </div>
        <div className="setting">
          <div>
            <h3>Versiones propias</h3>
            <p>
              Antes de activar una versión se ensaya, para saber a qué
              documentos afecta. Desde aquí no se puede activar.
            </p>
          </div>
          <div>
            <p className="setting-value">
              <strong>
                {revisions.length
                  ? `${revisions.length} ${revisions.length === 1 ? "guardada" : "guardadas"}`
                  : "Ninguna guardada"}
              </strong>
              {pending.length ? (
                <Status tone="attention">{pending.length} sin activar</Status>
              ) : null}
            </p>
          </div>
        </div>
      </Section>

      {revisions.length ? (
        <Section id="profile-history" title="Historial de versiones">
          <table className="data">
            <thead>
              <tr>
                <th>Versión</th>
                <th>Estado</th>
                <th>Qué supone activarla</th>
                <th className="is-number">Documentos</th>
                <th>
                  <span className="visually-hidden">Acciones</span>
                </th>
              </tr>
            </thead>
            {revisions.map((revision) => {
              const [label, tone] = PROFILE_STATUS[revision.status] ?? [
                revision.status,
                "quiet" as const,
              ];
              return (
                <ItemRow
                  key={revision.id}
                  name={`la versión ${revision.version}`}
                  toggle="Detalle"
                  columns={5}
                  cells={
                    <>
                      <td className="item-name">
                        <strong>{revision.version}</strong>
                        <small>{dateTimeLabel(revision.created_at)}</small>
                      </td>
                      <td data-label="Estado">
                        <Status tone={tone}>{label}</Status>
                      </td>
                      <td data-label="Efecto">
                        {revision.compatibility_class
                          ? (COMPATIBILITY[revision.compatibility_class] ??
                            revision.compatibility_class)
                          : null}{" "}
                        {nextStep(revision)}
                      </td>
                      <td data-label="Documentos" className="is-number">
                        {revision.affected_document_count ?? "Sin ensayar"}
                      </td>
                    </>
                  }
                >
                  <Facts
                    items={[
                      ["Revisión", revision.id],
                      ["Perfil", revision.profile_id],
                      ["Huella", revision.profile_hash],
                      ["Compatibilidad", revision.compatibility_class],
                      ["Sustituye a", revision.supersedes_revision_id],
                      ["Versión de los documentos", revision.corpus_revision],
                      ["Último ensayo", revision.latest_dry_run_id],
                    ]}
                  />
                </ItemRow>
              );
            })}
          </table>
        </Section>
      ) : null}
    </main>
  );
}
