import { documentTypeLabel, relationLabel } from "../../../lib/knowledge-words";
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
    kinds?: string[];
    relations?: string[];
  };
  revisions: ProfileRevision[];
};

const DESCRIPTION =
  "Un perfil define qué tipos de conocimiento admite una base y cómo se revisan. Aquí se consulta; esta página no lo cambia.";

const KIND_MEANING: Readonly<Record<string, string>> = {
  claim: "Algo que se da por cierto y necesita respaldo",
  decision: "Lo que se eligió y por qué",
  rule: "Lo que hay que cumplir",
  workflow: "Los pasos para hacer algo",
  concept: "Qué significa un término",
  example: "Un caso que ilustra",
  counterexample: "Un caso que no se debe imitar",
};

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
        <PageHeader title="Perfiles" help={DESCRIPTION} />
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
        help={DESCRIPTION}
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

      <section className="lead-card" aria-labelledby="profile-active">
        <div>
          <Status tone="ok">En uso</Status>
          <h2 id="profile-active">
            {builtIn
              ? "Perfil incluido en AKP"
              : `${active.profileId}, versión ${active.version}`}
          </h2>
          <p>
            {builtIn
              ? "La base no tiene uno propio."
              : "Se aplica a todo lo que se procesa y revisa en esta base."}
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
        <dl className="figures">
          <div>
            <dt>Tipos de conocimiento</dt>
            <dd>{active.kinds?.length ?? "—"}</dd>
          </div>
          <div>
            <dt>Relaciones</dt>
            <dd>{active.relations?.length ?? "—"}</dd>
          </div>
          <div>
            <dt>Versiones propias</dt>
            <dd>{revisions.length}</dd>
          </div>
          {pending.length ? (
            <div>
              <dt>Sin activar</dt>
              <dd>{pending.length}</dd>
            </div>
          ) : null}
        </dl>
      </section>

      {active.kinds?.length ? (
        <Section id="profile-kinds" title="Qué se puede guardar">
          <ul className="tiles">
            {active.kinds.map((kind) => (
              <li key={kind}>
                <strong>{documentTypeLabel(kind)}</strong>
                <small>{KIND_MEANING[kind] ?? kind}</small>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      {active.relations?.length ? (
        <Section id="profile-relations" title="Cómo se puede relacionar">
          <ul className="chips">
            {active.relations.map((relation) => (
              <li key={relation}>{relationLabel(relation)}</li>
            ))}
          </ul>
        </Section>
      ) : null}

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
