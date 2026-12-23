import { localized, t } from "../../../lib/i18n";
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

const DESCRIPTION = () =>
  t(
    "Un perfil define qué tipos de conocimiento admite una base y cómo se revisan. Aquí se consulta; esta página no lo cambia.",
  );

const KIND_MEANING: Readonly<Record<string, string>> = localized(() => ({
  claim: t("Algo que se da por cierto y necesita respaldo"),
  decision: t("Lo que se eligió y por qué"),
  rule: t("Lo que hay que cumplir"),
  workflow: t("Los pasos para hacer algo"),
  concept: t("Qué significa un término"),
  example: t("Un caso que ilustra"),
  counterexample: t("Un caso que no se debe imitar"),
}));

/** What is still needed before a revision takes effect. */
function nextStep(revision: ProfileRevision): string | null {
  if (["ACTIVE", "SUPERSEDED", "RETIRED"].includes(revision.status))
    return null;
  if (!revision.compatibility_class)
    return t("Falta ensayarlo para saber a cuántos documentos afecta.");
  if (revision.compatibility_class !== "NON_BREAKING")
    return t("Hay que revisarlo y adaptar los documentos antes de activarlo.");
  return revision.status === "VALIDATED" ? t("Solo falta activarlo.") : null;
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
        <PageHeader title={t("Perfiles")} help={DESCRIPTION()} />
        <Empty>{NO_BASES()}</Empty>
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
        title={t("Perfiles")}
        help={DESCRIPTION()}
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
          <Status tone="ok">{t("En uso")}</Status>
          <h2 id="profile-active">
            {builtIn
              ? t("Perfil incluido en AKP")
              : t`${active.profileId}, versión ${active.version}`}
          </h2>
          <p>
            {builtIn
              ? t("La base no tiene uno propio.")
              : t("Se aplica a todo lo que se procesa y revisa en esta base.")}
          </p>
          <TechDetails
            items={[
              [t("Perfil"), active.profileId],
              [t("Versión"), active.version],
              [t("Origen"), active.source],
              [t("Estado"), active.status],
              [t("Huella"), active.profileHash],
              [t("Revisión"), active.revisionId],
              [t("Clave de la base"), selected.vault_key],
            ]}
          />
        </div>
        <dl className="figures">
          <div>
            <dt>{t("Tipos de conocimiento")}</dt>
            <dd>{active.kinds?.length ?? "—"}</dd>
          </div>
          <div>
            <dt>{t("Relaciones")}</dt>
            <dd>{active.relations?.length ?? "—"}</dd>
          </div>
          <div>
            <dt>{t("Versiones propias")}</dt>
            <dd>{revisions.length}</dd>
          </div>
          {pending.length ? (
            <div>
              <dt>{t("Sin activar")}</dt>
              <dd>{pending.length}</dd>
            </div>
          ) : null}
        </dl>
      </section>

      {active.kinds?.length ? (
        <Section id="profile-kinds" title={t("Qué se puede guardar")}>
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
        <Section id="profile-relations" title={t("Cómo se puede relacionar")}>
          <ul className="chips">
            {active.relations.map((relation) => (
              <li key={relation}>{relationLabel(relation)}</li>
            ))}
          </ul>
        </Section>
      ) : null}

      {revisions.length ? (
        <Section id="profile-history" title={t("Historial de versiones")}>
          <table className="data">
            <thead>
              <tr>
                <th>{t("Versión")}</th>
                <th>{t("Estado")}</th>
                <th>{t("Qué supone activarla")}</th>
                <th className="is-number">{t("Documentos")}</th>
                <th>
                  <span className="visually-hidden">{t("Acciones")}</span>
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
                  name={t`la versión ${revision.version}`}
                  toggle={t("Detalle")}
                  columns={5}
                  cells={
                    <>
                      <td className="item-name">
                        <strong>{revision.version}</strong>
                        <small>{dateTimeLabel(revision.created_at)}</small>
                      </td>
                      <td data-label={t("Estado")}>
                        <Status tone={tone}>{label}</Status>
                      </td>
                      <td data-label={t("Efecto")}>
                        {revision.compatibility_class
                          ? (COMPATIBILITY[revision.compatibility_class] ??
                            revision.compatibility_class)
                          : null}{" "}
                        {nextStep(revision)}
                      </td>
                      <td data-label={t("Documentos")} className="is-number">
                        {revision.affected_document_count ?? t("Sin ensayar")}
                      </td>
                    </>
                  }
                >
                  <Facts
                    items={[
                      [t("Revisión"), revision.id],
                      [t("Perfil"), revision.profile_id],
                      [t("Huella"), revision.profile_hash],
                      [t("Compatibilidad"), revision.compatibility_class],
                      [t("Sustituye a"), revision.supersedes_revision_id],
                      [
                        t("Versión de los documentos"),
                        revision.corpus_revision,
                      ],
                      [t("Último ensayo"), revision.latest_dry_run_id],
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
