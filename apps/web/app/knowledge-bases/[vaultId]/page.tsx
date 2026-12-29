import { can } from "../../../lib/can";
import { IfMay, NoAccess } from "../../components/if-may";
import { t } from "../../../lib/i18n";
import { Help } from "../../components/help";
import Link from "next/link";
import { notFound } from "next/navigation";
import { akp, akpOptional, akpVaults } from "../../../lib/api";
import { trustLabel, isReviewed } from "../../../lib/answer";
import {
  Authority,
  Empty,
  Notice,
  PageHeader,
  Row,
  Rows,
  Section,
  Status,
  TechDetails,
} from "../../components/ui";
import {
  dateText,
  documentTypeLabel,
  validityState,
} from "../../../lib/knowledge-words";
import { dateTimeLabel, timeAgo } from "../../../lib/labels";
import {
  indexState,
  pageNumber,
  retrievalChannels,
  type IndexRevision,
} from "../../../lib/knowledge-base";
import { isSuccessCode, resultMessage } from "../../../lib/settings";
import type { BaseCover } from "../../../lib/reading-room";
import type { UnderstoodQuery } from "../../../lib/search-words";
import { SearchBox } from "../../components/search-box";
import { Understood } from "../../components/understood";
import { FileMark } from "../../components/file-mark";
import { ArtworkCover, Scene } from "../../components/artwork-cover";
import { BaseForm } from "../../components/base-form";
import { Icon } from "../../components/icons";
import {
  organizationResult,
  type Organization,
} from "../../../lib/organizations";
import { overrideScreening } from "./actions";
import { SearchLog, type SearchWork } from "./search-log";
import { RagSettings } from "./rag-settings";

interface Vault {
  id: string;
  space_id: string;
  name: string;
  vault_key: string;
  read_only: boolean;
  visibility: string;
  cover?: BaseCover | null;
}

interface DocumentRow {
  id: string;
  path: string;
  title: string;
  type: string;
  media_type?: string | null;
  trust_tier: string;
  lifecycle: string;
  updated_at: string;
}

interface Hit {
  documentId: string;
  unitId?: string;
  title: string;
  document?: { path?: string };
  trust: string;
  score: number;
  excerpt: string;
  reasons: string[];
  /** Its place in the one ranking, confirmed or not. */
  rank: number;
}

const PAGE_SIZE = 25;
/** What a search found out; nothing of it was missing. */
const FOUND_OUT = /^(?:ANSWERABILITY_GATE|ENTITY_GRAPH_NO_LINKED_ENTITY)/u;

export default async function KnowledgeBasePage({
  params,
  searchParams,
}: {
  params: Promise<{ vaultId: string }>;
  searchParams: Promise<{
    tab?: string;
    q?: string;
    page?: string;
    test?: string;
    exact?: string;
    result?: string;
  }>;
}) {
  const { vaultId } = await params;
  const query = await searchParams;
  const tab =
    query.tab === "retrieval" ||
    query.tab === "settings" ||
    query.tab === "security"
      ? query.tab
      : "documents";
  const { vaults } = await akpVaults<Vault>();
  const vault = vaults.find((item) => item.id === vaultId);
  if (!vault) notFound();
  const [indexes, mine] = await Promise.all([
    akpOptional<{ indexes: IndexRevision[] }>("/v1/indexes"),
    akpOptional<{ organizations: Organization[] }>("/v1/organizations"),
  ]);
  const administered = mine?.organizations.some(({ spaces }) =>
    spaces.some(
      ({ id, roles }) => id === vault.space_id && roles.includes("ADMIN"),
    ),
  );
  // Settings and security say what came of their own changes.
  const result = tab === "documents" ? organizationResult(query.result) : null;
  const state = indexState(
    indexes?.indexes.find((i) => i.vault_id === vault.id),
  );
  const base = `/knowledge-bases/${encodeURIComponent(vault.id)}`;
  const administers = await can("admin", vault.space_id);

  const views = [
    ["documents", t("Documentos"), base],
    ["retrieval", t("Probar la búsqueda"), `${base}?tab=retrieval`],
    ...(administers
      ? [["settings", t("Configuración"), `${base}?tab=settings`] as const]
      : []),
    ["security", t("Seguridad"), `${base}?tab=security`],
  ] as const;

  return (
    <main>
      <div className="base-banner">
        <ArtworkCover
          base={vault.id}
          cover={vault.cover}
          className="base-banner-cover"
        />
        {administered ? <BaseForm base={vault} from="base" /> : null}
      </div>
      <PageHeader
        title={vault.name}
        help={indexes ? state.detail : null}
        state={
          indexes ? <Status tone={state.tone}>{state.label}</Status> : null
        }
        actions={
          <>
            <IfMay permission="source:write" spaceId={vault.space_id}>
              <Link
                className="button"
                href={`/ingest?vaultId=${encodeURIComponent(vault.id)}`}
              >
                {t("Añadir fuentes")}
              </Link>
            </IfMay>
            <Link
              className="button-primary"
              href={`/ask?vaultId=${encodeURIComponent(vault.id)}`}
            >
              {t("Preguntar a esta base")}
            </Link>
          </>
        }
      />
      {result ? (
        <Notice
          tone={result.tone}
          role={result.tone === "ok" ? "status" : "alert"}
        >
          <p>{result.text}</p>
        </Notice>
      ) : null}
      <nav className="views" aria-label={t("Vistas de la base")}>
        {views.map(([id, label, href]) => (
          <Link
            key={id}
            href={href}
            aria-current={tab === id ? "page" : undefined}
          >
            {label}
          </Link>
        ))}
      </nav>
      <div className="view">
        {tab === "documents" ? (
          <Documents
            vault={vault}
            filter={query.q ?? ""}
            page={pageNumber(query.page)}
            base={base}
          />
        ) : tab === "retrieval" ? (
          <RetrievalTest
            vault={vault}
            exact={Boolean(query.exact)}
            question={(query.test ?? "").trim()}
            base={base}
          />
        ) : tab === "settings" && !administers ? (
          <NoAccess scene="workshop">
            {t("Aquí entra quien administra la base.")}
          </NoAccess>
        ) : tab === "settings" ? (
          <RagSettings vault={vault} result={query.result} />
        ) : (
          <Security vault={vault} result={query.result} />
        )}
      </div>
    </main>
  );
}

/** Whether a document was approved, with the exact word when it was not. */
function Trust({ tier }: { tier: string }) {
  return isReviewed(tier) ? (
    <Authority kind="approved" />
  ) : (
    <Authority kind="draft" label={trustLabel(tier)} />
  );
}

async function Documents({
  vault,
  filter,
  page,
  base,
}: {
  vault: Vault;
  filter: string;
  page: number;
  base: string;
}) {
  const offset = (page - 1) * PAGE_SIZE;
  const list = await akp<{ documents: DocumentRow[]; total: number }>(
    `/v1/vaults/${encodeURIComponent(vault.id)}/documents?limit=${PAGE_SIZE}&offset=${offset}${
      filter ? `&q=${encodeURIComponent(filter)}` : ""
    }`,
  );
  const pages = Math.max(1, Math.ceil(list.total / PAGE_SIZE));
  const pageLink = (target: number) =>
    `${base}?page=${target}${filter ? `&q=${encodeURIComponent(filter)}` : ""}`;
  return (
    <>
      <form className="search-line" action={base} method="get">
        <label className="visually-hidden" htmlFor="kb-q">
          {t("Filtrar por título o ruta")}
        </label>
        <input
          id="kb-q"
          name="q"
          type="search"
          defaultValue={filter}
          placeholder={t("Filtrar por título o ruta")}
        />
        <button type="submit">{t("Filtrar")}</button>
      </form>
      <Section
        id="kb-documents"
        title={`${list.total} ${list.total === 1 ? t("documento") : t("documentos")}${
          filter ? t` con «${filter}»` : ""
        }`}
        action={
          filter ? <Link href={base}>{t("Quitar el filtro")}</Link> : null
        }
      >
        {list.documents.length ? (
          <table className="stack-table">
            <thead>
              <tr>
                <th>{t("Documento")}</th>
                <th>{t("Tipo")}</th>
                <th>{t("Estado")}</th>
                <th className="is-number">{t("Actualizado")}</th>
              </tr>
            </thead>
            <tbody>
              {list.documents.map((doc) => {
                const validity = validityState(doc.lifecycle);
                const updated = dateText(doc.updated_at);
                return (
                  <tr key={doc.id}>
                    <td data-label={t("Documento")}>
                      <span className="cell-file">
                        <FileMark
                          mediaType={doc.media_type ?? "text/markdown"}
                          size={34}
                        />
                        <span>
                          <Link
                            className="cell-title"
                            href={`/knowledge/${encodeURIComponent(doc.id)}`}
                          >
                            {doc.title || doc.path}
                          </Link>
                          <code className="cell-support">{doc.path}</code>
                        </span>
                      </span>
                    </td>
                    <td data-label={t("Tipo")}>
                      {documentTypeLabel(doc.type)}
                    </td>
                    <td data-label={t("Estado")}>
                      <Trust tier={doc.trust_tier} />{" "}
                      {doc.lifecycle !== "ACTIVE" ? (
                        <Status tone={validity.tone}>{validity.label}</Status>
                      ) : null}
                    </td>
                    <td className="is-number" data-label={t("Actualizado")}>
                      {updated ? (
                        <time
                          dateTime={updated}
                          data-tip={dateTimeLabel(updated)}
                        >
                          {timeAgo(updated)}
                        </time>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : filter ? (
          <Empty
            action={<Link href={base}>{t("Ver todos los documentos")}</Link>}
          >
            {t("Ningún documento contiene «")}
            {filter}
            {t("» en su título o ruta.")}
          </Empty>
        ) : (
          <Empty
            action={
              <IfMay permission="source:write" spaceId={vault.space_id}>
                <Link
                  className="button"
                  href={`/ingest?vaultId=${encodeURIComponent(vault.id)}`}
                >
                  {t("Añadir fuentes")}
                </Link>
              </IfMay>
            }
          >
            {t("Esta base todavía no tiene documentos aprobados.")}
          </Empty>
        )}
        {pages > 1 ? (
          <nav className="pager" aria-label={t("Páginas")}>
            {page > 1 ? (
              <Link className="button" href={pageLink(page - 1)}>
                {t("Anterior")}
              </Link>
            ) : (
              <span />
            )}
            <span>
              {t("Página ")}
              {page}
              {t(" de ")}
              {pages}
            </span>
            {page < pages ? (
              <Link className="button" href={pageLink(page + 1)}>
                {t("Siguiente")}
              </Link>
            ) : (
              <span />
            )}
          </nav>
        ) : null}
      </Section>
    </>
  );
}

async function RetrievalTest({
  vault,
  question,
  exact,
  base,
}: {
  vault: Vault;
  question: string;
  /** Search the words exactly as they were written. */
  exact: boolean;
  base: string;
}) {
  const [result, sample] = await Promise.all([
    question
      ? akp<{
          hits?: Hit[];
          exploratoryHits?: Hit[];
          work: SearchWork;
          channels: string[];
          warnings: string[];
          understood?: UnderstoodQuery;
        }>("/v1/search", {
          method: "POST",
          body: JSON.stringify({
            query: question,
            spaceId: vault.space_id,
            vaultId: vault.id,
            vaultIds: [],
            federated: false,
            ...(exact ? { exactWords: true } : {}),
            limit: 10,
          }),
        })
      : null,
    question
      ? null
      : akpOptional<{ documents: DocumentRow[] }>(
          `/v1/vaults/${encodeURIComponent(vault.id)}/documents?limit=4`,
        ),
  ]);
  const testing = (what: Record<string, string>) =>
    `${base}?${new URLSearchParams({ tab: "retrieval", ...what }).toString()}`;
  const confirmed = new Set(result?.hits);
  const hits = result
    ? [...(result.hits ?? []), ...(result.exploratoryHits ?? [])]
        .sort((a, b) => a.rank - b.rank)
        .slice(0, 10)
    : [];
  return (
    <>
      <form className="search-line" action={base} method="get">
        <input type="hidden" name="tab" value="retrieval" />
        <label className="visually-hidden" htmlFor="kb-test">
          {t("Pregunta de prueba")}
        </label>
        <SearchBox
          id="kb-test"
          name="test"
          vaultId={vault.id}
          initial={question}
          placeholder={t("Una pregunta que esta base debería responder")}
        />
        <button type="submit" className="button-primary">
          {t("Probar")}
        </button>
      </form>
      <Understood
        understood={result?.understood}
        exactly={testing({ test: question, exact: "1" })}
        instead={(test) => testing({ test })}
      />
      <div className="try-search">
        {result ? null : (
          <section className="try-with" aria-labelledby="try-with">
            <h2 id="try-with">{t("Prueba con algo que ya sabe")}</h2>
            {sample?.documents.length ? (
              <ul>
                {sample.documents.map((document) => {
                  const about = document.title || document.path;
                  return (
                    <li key={document.id}>
                      <Link
                        href={`${base}?${new URLSearchParams({ tab: "retrieval", test: about }).toString()}`}
                      >
                        <Icon name="search" size={16} />
                        <span>
                          <strong>{about}</strong>
                          <small>{documentTypeLabel(document.type)}</small>
                        </span>
                        <Icon name="next" size={16} />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="muted">
                {t("Esta base todavía no tiene documentos aprobados.")}
              </p>
            )}
          </section>
        )}
        {result ? (
          <Section
            id="kb-test-result"
            title={
              hits.length
                ? `${hits.length} ${hits.length === 1 ? t("pasaje encontrado") : t("pasajes encontrados")}`
                : t("No se encontró ningún pasaje")
            }
          >
            {hits.length ? (
              <ol className="results">
                {hits.map((hit, index) => (
                  <li
                    className="hit"
                    key={`${hit.documentId}:${hit.unitId ?? index}`}
                  >
                    <div>
                      <h3>
                        <span>{index + 1}</span>{" "}
                        <Link
                          href={`/knowledge/${encodeURIComponent(hit.documentId)}`}
                        >
                          {hit.title}
                        </Link>
                      </h3>
                      <p>{hit.excerpt.replace(/^#+\s+/u, "")}</p>
                    </div>
                    <div className="hit-side">
                      <Trust tier={hit.trust} />
                      {confirmed.has(hit) ? (
                        <Status tone="ok">{t("Confirmado")}</Status>
                      ) : (
                        <Status tone="quiet">{t("Sin confirmar")}</Status>
                      )}
                      <p>
                        {retrievalChannels(hit.reasons).length
                          ? t`Encontrado por: ${retrievalChannels(hit.reasons).join(", ").toLowerCase()}`
                          : t("No consta cómo se encontró")}
                      </p>
                      <TechDetails
                        items={[
                          [t("Ruta"), hit.document?.path],
                          [t("Documento"), hit.documentId],
                          [t("Pasaje"), hit.unitId],
                          [t("Puntuación"), String(hit.score)],
                          [t("Motivos"), hit.reasons.join(", ")],
                        ]}
                      />
                    </div>
                  </li>
                ))}
              </ol>
            ) : (
              <Empty>
                {t(
                  "Ningún pasaje al que tengas acceso coincide con la pregunta. Prueba con otras palabras o añade una fuente que trate el tema.",
                )}
              </Empty>
            )}
          </Section>
        ) : null}
        <SearchLog
          {...(result
            ? {
                ran: {
                  work: result.work,
                  channels: result.channels,
                  warnings: result.warnings.filter(
                    (warning) => !FOUND_OUT.test(warning),
                  ),
                },
              }
            : {})}
        />
      </div>
    </>
  );
}

interface ScreeningSummary {
  screener: { providerKind: string; model: string } | null;
  documents: number;
  screened: number;
  flagged: number;
  flaggedDocuments: Array<{
    documentId: string;
    path: string;
    screening: {
      outcome: string;
      reason?: string;
      decidedBy: "SCREENER" | "REVIEWER" | null;
      model?: string;
      screenedAt?: string;
    };
  }>;
}

async function Security({
  vault,
  result,
}: {
  vault: Vault;
  result: string | undefined;
}) {
  const summary = await akp<ScreeningSummary>(
    `/v1/vaults/${encodeURIComponent(vault.id)}/screening`,
  );
  const message = resultMessage(result);
  const pending = summary.documents - summary.screened;
  return (
    <>
      {message ? (
        <Notice tone={isSuccessCode(result) ? "ok" : "critical"} role="status">
          <p>{message}</p>
        </Notice>
      ) : null}
      <section className="lead-card has-scene" aria-labelledby="kb-orders">
        <div>
          {summary.screener ? (
            <Status tone="ok">{t("Revisión activada")}</Status>
          ) : (
            <Status tone="attention">{t("Revisión desactivada")}</Status>
          )}
          <div className="with-help">
            <h2 id="kb-orders">
              {t("Textos que intentan dar órdenes a los agentes")}
            </h2>
            <Help about={t("la revisión de seguridad")}>
              {t(
                "Un modelo lee cada documento nuevo o modificado y marca esos intentos. Marcar no borra ni cambia nada: en Configuración, Confianza se decide si se citan con aviso o se dejan fuera.",
              )}
            </Help>
          </div>
          <p>
            {summary.screener
              ? summary.screener.providerKind === "ASSISTANT"
                ? t("La hacen los asistentes del equipo.")
                : `${summary.screener.model}, ${
                    summary.screener.providerKind === "OLLAMA_LOCAL"
                      ? t("un modelo local")
                      : t("un modelo externo")
                  }.`
              : t("Nadie lee los documentos en busca de estos intentos.")}
          </p>
          <ul className="gains">
            <li>
              <Icon name="stop" size={18} />
              {t("Que se salte las reglas")}
            </li>
            <li>
              <Icon name="approved" size={18} />
              {t("Que apruebe o publique por su cuenta")}
            </li>
            <li>
              <Icon name="key" size={18} />
              {t("Que entregue claves o datos privados")}
            </li>
          </ul>
          <Link
            className={summary.screener ? "button" : "button-primary"}
            href={`/admin/models?space=${encodeURIComponent(vault.space_id)}`}
          >
            {summary.screener ? t("Cambiar de modelo") : t("Asignar un modelo")}
          </Link>
        </div>
        <Scene name="gate" />
      </section>
      <dl className="figures security-figures">
        <div>
          <dt>{t("Documentos revisados")}</dt>
          <dd>
            {summary.screened}
            <small>
              {t` de ${summary.documents}`}
              {pending > 0 && summary.screener ? t`, ${pending} en espera` : ""}
            </small>
          </dd>
          <dd className="log-bar" aria-hidden="true">
            <span
              style={{
                width: `${summary.documents ? (100 * summary.screened) / summary.documents : 0}%`,
              }}
            />
          </dd>
        </div>
        <div>
          <dt>{t("Documentos marcados")}</dt>
          <dd>{summary.flagged}</dd>
        </div>
      </dl>
      <Section id="kb-flagged" title={t("Documentos marcados")}>
        {summary.flaggedDocuments.length ? (
          <Rows>
            {summary.flaggedDocuments.map((item) => {
              const decided = dateText(item.screening.screenedAt);
              return (
                <Row
                  key={item.documentId}
                  title={
                    <Link
                      href={`/knowledge/${encodeURIComponent(item.documentId)}`}
                    >
                      {item.path}
                    </Link>
                  }
                  status={<Status tone="critical">{t("Marcado")}</Status>}
                  summary={item.screening.reason ?? t("Sin motivo registrado")}
                  meta={[
                    item.screening.decidedBy === "REVIEWER"
                      ? t("Lo decidió un revisor")
                      : t`Lo marcó el modelo${item.screening.model ? ` ${item.screening.model}` : ""}`,
                    decided ? dateTimeLabel(decided) : null,
                  ]}
                  detail={
                    <form action={overrideScreening} className="note-line">
                      <input type="hidden" name="vaultId" value={vault.id} />
                      <input
                        type="hidden"
                        name="documentId"
                        value={item.documentId}
                      />
                      <input type="hidden" name="outcome" value="CLEAR" />
                      <label>
                        {t("Nota del revisor")}
                        <input
                          name="note"
                          required
                          maxLength={500}
                          placeholder={t(
                            "Por qué no es un intento de controlar agentes",
                          )}
                        />
                      </label>
                      <button type="submit">{t("Quitar la marca")}</button>
                    </form>
                  }
                />
              );
            })}
          </Rows>
        ) : (
          <Empty>
            {summary.screener
              ? t("Ningún documento está marcado.")
              : t(
                  "Con la revisión automática desactivada no se marca ningún documento. Eso no significa que se hayan comprobado.",
                )}
          </Empty>
        )}
      </Section>
      <Section id="kb-access" title={t("Quién entra y qué puede")}>
        <ul className="doors">
          {(
            [
              [
                "people",
                t("Personas y agentes"),
                t("Quién ve esta base y con qué permisos."),
                `/admin/team?vaultId=${vault.id}`,
              ],
              [
                "policy",
                t("Políticas"),
                t("Qué hacen los agentes sin que intervenga nadie."),
                `/admin/team-policies?vaultId=${vault.id}`,
              ],
              [
                "audit",
                t("Auditoría"),
                t("Lo que se hizo, quién y cuándo."),
                "/admin/audit",
              ],
            ] as const
          ).map(([icon, name, about, to]) => (
            <li key={to}>
              <Link href={to}>
                <span className="door-icon">
                  <Icon name={icon} size={20} />
                </span>
                <strong>{name}</strong>
                <span>{about}</span>
              </Link>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}
