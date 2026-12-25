import { can } from "../../lib/can";
import { t } from "../../lib/i18n";
import Link from "next/link";
import { Icon, type IconName } from "../components/icons";
import { Authority, Notice, PageHeader, Section } from "../components/ui";
import { akpOptional } from "../../lib/api";
import { quantity } from "../../lib/work-labels";
import { stepStates } from "./steps";

interface PlatformStatus {
  status: string;
  corpus?: {
    documents?: number;
    sources?: number;
    vaults?: Array<{
      id: string;
      vault_key: string;
      name: string;
      current_revision?: string | null;
      last_imported_at?: string | null;
    }>;
  };
  indexes?: Array<{
    vault_id: string;
    corpus_revision?: string | null;
    lexical_revision?: string | null;
    status?: string;
  }>;
}

type Step = {
  icon: IconName;
  title: string;
  body: string;
  href: string;
  action: string;
};

export default async function GettingStartedPage() {
  const status = await akpOptional<PlatformStatus>("/v1/status");
  const vaults = status?.corpus?.vaults ?? [];
  const indexes = status?.indexes ?? [];
  const hasVault = vaults.length > 0;
  const hasImportedCorpus =
    Number(status?.corpus?.documents ?? 0) > 0 ||
    vaults.some((vault) => Boolean(vault.last_imported_at));
  const hasSearchableIndex = indexes.some(
    (index) =>
      Boolean(index.corpus_revision) &&
      Boolean(index.lexical_revision) &&
      ["CONSISTENT", "READY"].includes(String(index.status ?? "")),
  );

  const documents = Number(status?.corpus?.documents ?? 0);

  const steps: Step[] = [
    {
      icon: "base",
      title: t("Tener una base"),
      body: hasVault
        ? t`Puedes ver ${quantity(vaults.length, t("base"), t("bases"))}.`
        : t("Crea una, o pide a tu equipo que te invite a la suya."),
      href: "/admin/spaces",
      action: hasVault ? t("Ver las bases") : t("Crear una base"),
    },
    {
      icon: "source",
      title: t("Añadir material"),
      body: hasImportedCorpus
        ? t`Hay ${quantity(documents, t("documento"), t("documentos"))} a tu alcance.`
        : t("De cada documento sale una propuesta para revisar."),
      href: "/ingest",
      action: t("Añadir fuentes"),
    },
    {
      icon: "review",
      title: t("Aprobar lo que vale"),
      body: hasSearchableIndex
        ? t("Lo aprobado ya se puede buscar.")
        : t("Solo se busca y se cita lo aprobado."),
      href: "/reviews",
      action: t("Ver las revisiones"),
    },
    {
      icon: "ask",
      title: t("Preguntar"),
      body: t("La respuesta enseña de dónde sale cada cosa."),
      href: "/ask",
      action: t("Hacer una pregunta"),
    },
    {
      icon: "agent",
      title: t("Conectar tu asistente"),
      body: t("Consulta y propone desde la aplicación que ya usas."),
      href: "/agents#conectar",
      action: t("Conectar un asistente"),
    },
  ];
  const adds = !hasVault || (await can("source:write"));
  const states = stepStates([hasVault, hasImportedCorpus, hasSearchableIndex]);
  return (
    <main>
      <PageHeader
        title={t("Primeros pasos")}
        description={
          states[3] === "next"
            ? t("Todo está preparado: ya puedes preguntar.")
            : null
        }
      />
      {!status ? (
        <Notice
          tone="attention"
          title={t("No se ve el estado de ninguna base")}
        >
          <p>
            {t(
              "Puede que tu cuenta todavía no tenga permiso de lectura en ninguna. Pídelo a quien administra el equipo.",
            )}
          </p>
        </Notice>
      ) : null}

      <ol className="path">
        {steps.map((step, index) => {
          const state = states[index]!;
          return (
            <li key={step.title} className={`is-${state}`}>
              <span className="flow-icon">
                <Icon name={state === "done" ? "approved" : step.icon} />
              </span>
              <div>
                <p className="row-title">{step.title}</p>
                <p className="muted">
                  {state === "done" ? <strong>{t("Hecho.")} </strong> : null}
                  {step.body}
                </p>
              </div>
              {step.href === "/ingest" && !adds ? null : (
                <Link
                  className={state === "next" ? "button-primary" : "button"}
                  href={step.href}
                >
                  {step.action}
                </Link>
              )}
            </li>
          );
        })}
      </ol>

      <Section id="authority" title={t("Qué valor tiene cada texto")}>
        <ul className="boxes">
          {(
            [
              ["source", t("El original. Nadie lo ha aprobado todavía.")],
              ["draft", t("Una propuesta que espera revisión.")],
              ["approved", t("Revisado y publicado: es lo que se cita.")],
            ] as const
          ).map(([kind, meaning]) => (
            <li className="box" key={kind}>
              <Authority kind={kind} />
              <p className="muted">{meaning}</p>
            </li>
          ))}
        </ul>
      </Section>
    </main>
  );
}
