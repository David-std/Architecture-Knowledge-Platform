import { akp } from "../../../lib/api";
import { dateTimeLabel } from "../../../lib/labels";
import {
  Empty,
  PageHeader,
  Row,
  Rows,
  Section,
  Status,
  TechDetails,
} from "../../components/ui";
import { BaseSwitcher, NO_BASES } from "../base-switcher";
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
            <Status tone={pending.length ? "attention" : "quiet"}>
              {pending.length
                ? `${pending.length} ${pending.length === 1 ? "versión pendiente" : "versiones pendientes"} de activar`
                : "Sin versiones pendientes"}
            </Status>
          </>
        }
      />

      <Section id="profile-active" title="En uso">
        <Rows>
          <Row
            title={
              builtIn
                ? "Perfil incluido en AKP"
                : `${active.profileId}, versión ${active.version}`
            }
            status={<Status tone="ok">En uso</Status>}
            summary={
              builtIn
                ? "La base no tiene un perfil propio, así que usa el que trae AKP para bases existentes."
                : "Se aplica a todo lo que se procesa y revisa en esta base."
            }
            detail={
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
            }
          />
        </Rows>
      </Section>

      <Section
        id="profile-history"
        title="Versiones propias de esta base"
        description="Antes de activar una versión se ensaya, para saber a qué documentos afecta."
      >
        {revisions.length ? (
          <Rows>
            {revisions.map((revision) => {
              const [label, tone] = PROFILE_STATUS[revision.status] ?? [
                revision.status,
                "quiet" as const,
              ];
              return (
                <Row
                  key={revision.id}
                  title={`Versión ${revision.version}`}
                  status={<Status tone={tone}>{label}</Status>}
                  summary={[
                    revision.compatibility_class
                      ? (COMPATIBILITY[revision.compatibility_class] ??
                        revision.compatibility_class)
                      : null,
                    nextStep(revision),
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  meta={[
                    revision.affected_document_count === null
                      ? "Sin ensayar"
                      : `Afecta a ${revision.affected_document_count} ${revision.affected_document_count === 1 ? "documento" : "documentos"}`,
                    `Creada el ${dateTimeLabel(revision.created_at)}`,
                  ]}
                  detail={
                    <TechDetails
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
                  }
                />
              );
            })}
          </Rows>
        ) : (
          <Empty>Esta base no ha guardado ninguna versión propia.</Empty>
        )}
      </Section>
    </main>
  );
}
