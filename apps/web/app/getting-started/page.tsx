import { localized, t } from "../../lib/i18n";
import Link from "next/link";
import { Authority, Notice, PageHeader, Status } from "../components/ui";
import { akpOptional } from "../../lib/api";
import { quantity, sentenceList } from "../../lib/work-labels";
import { stepStates, type StepState } from "./steps";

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

const STATES: Record<
  StepState,
  { label: string; tone: "ok" | "attention" | "quiet" }
> = localized(() => ({
  done: { label: t("Hecho"), tone: "ok" },
  next: { label: t("Siguiente"), tone: "attention" },
  later: { label: t("Después"), tone: "quiet" },
}));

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
  const hasSources = Number(status?.corpus?.sources ?? 0) > 0;

  const documents = Number(status?.corpus?.documents ?? 0);
  const sources = Number(status?.corpus?.sources ?? 0);

  const steps = [
    {
      title: t("Tener acceso a una base de conocimiento"),
      body: hasVault
        ? t`Puedes ver ${sentenceList(vaults.map((vault) => vault.name))}.`
        : t(
            "Todavía no ves ninguna. Quien administra el servidor la registra y después te da acceso.",
          ),
      href: "/admin/spaces",
      action: t("Revisar acceso"),
    },
    {
      title: t("Añadir material"),
      body: hasImportedCorpus
        ? t`Hay ${quantity(documents, t("documento"), t("documentos"))} a tu alcance.`
        : t(
            "Sube un documento y sigue su procesamiento. Una colección de notas que ya exista la importa quien administra el servidor, sin modificarla.",
          ),
      href: "/ingest",
      action: t("Añadir fuentes"),
    },
    {
      title: t("Comprobar que se puede buscar"),
      body: hasSearchableIndex
        ? t("Al menos una base tiene la búsqueda al día.")
        : t(
            "Ninguna base tiene aún la búsqueda preparada. Hasta entonces, una búsqueda vacía no significa que falte conocimiento.",
          ),
      href: "/admin/health",
      action: t("Ver salud"),
    },
    {
      title: t("Hacer una consulta"),
      body: t(
        "Encuentra los pasajes que tratan un tema, con su origen. Que un pasaje salga primero no lo hace más cierto.",
      ),
      href: "/search",
      action: t("Buscar"),
    },
    {
      title: t("Abrir una fuente"),
      body: hasSources
        ? t`Hay ${quantity(sources, t("fuente"), t("fuentes"))} para examinar: el original, el texto extraído y lo que se propuso a partir de él.`
        : t(
            "Cuando haya una, podrás comparar el original, el texto extraído y lo que se propuso a partir de él.",
          ),
      href: "/sources",
      action: t("Ver fuentes"),
    },
  ];
  const states = stepStates([hasVault, hasImportedCorpus, hasSearchableIndex]);
  const nextIndex = states.indexOf("next");
  const next = steps[nextIndex]!;
  const prepared = states.slice(0, 3).filter((state) => state === "done");

  return (
    <main>
      <PageHeader
        title={t("Primeros pasos")}
        description={
          prepared.length === 3
            ? t("Todo está preparado: ya puedes consultar.")
            : t`${prepared.length} de 3 preparativos hechos, según lo que tu cuenta puede ver.`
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

      <div className="home">
        <div>
          <section className="lead" aria-labelledby="next-step">
            <p className="lead-kind">{t("Siguiente paso")}</p>
            <h2 id="next-step">{next.title}</h2>
            <p>{next.body}</p>
            <div className="lead-foot">
              <Link className="button-primary" href={next.href}>
                {next.action}
              </Link>
            </div>
          </section>

          <section className="session-part" aria-labelledby="steps">
            <h2 id="steps">{t("El recorrido")}</h2>
            <ol className="steps">
              {steps.map((step, index) => {
                const state = states[index]!;
                return (
                  <li key={step.title}>
                    <span className="step-number">{index + 1}</span>
                    <span className="step-text">
                      <strong>{step.title}</strong>
                      {state === "next" ? null : <span>{step.body}</span>}
                    </span>
                    <Status tone={STATES[state].tone}>
                      {STATES[state].label}
                    </Status>
                    {state === "next" ? (
                      <span />
                    ) : (
                      <Link href={step.href}>{step.action}</Link>
                    )}
                  </li>
                );
              })}
            </ol>
            <p className="side-note">
              {t(
                "Consultar y abrir fuentes no se marcan como hechos: AKP no comprueba aquí si ya lo hiciste.",
              )}
            </p>
          </section>
        </div>

        <aside className="home-side" aria-label={t("Ayuda")}>
          <section aria-labelledby="authority">
            <h2 id="authority">{t("Qué valor tiene cada cosa")}</h2>
            <dl className="glossary">
              <dt>
                <Authority kind="source" />
              </dt>
              <dd>
                {t(
                  "Material original. Dice de dónde sale algo, pero nadie lo ha aprobado.",
                )}
              </dd>
              <dt>
                <Authority kind="draft" />
              </dt>
              <dd>
                {t("Propuesta de una persona o un agente que espera revisión.")}
              </dd>
              <dt>
                <Authority kind="approved" />
              </dt>
              <dd>
                {t(
                  "Conocimiento que pasó la revisión y está publicado. Es lo que se cita.",
                )}
              </dd>
              <dt>{t("Extracción")}</dt>
              <dd>
                {t(
                  "El texto leído de una fuente, a veces con reconocimiento de imagen. Puede tener errores: siempre enlaza con su original.",
                )}
              </dd>
              <dt>{t("Índice")}</dt>
              <dd>
                {t(
                  "Permite buscar y ver relaciones. No hace más cierto lo que encuentra.",
                )}
              </dd>
            </dl>
          </section>
          <section aria-labelledby="operator">
            <h2 id="operator">{t("Lo que se hace en el servidor")}</h2>
            <p className="side-note">
              {t(
                "Importar una colección de notas que ya existe y diagnosticar el servidor lo hace quien lo administra. Una ruta de tu equipo no sirve al añadir fuentes si AKP funciona en otra máquina: sube el archivo.",
              )}
            </p>
          </section>
        </aside>
      </div>
    </main>
  );
}
