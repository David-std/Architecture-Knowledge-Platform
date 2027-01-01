import { localized, t } from "../../lib/i18n";
import { documentTypeLabel, fileKind } from "../../lib/knowledge-words";
import { readPassage } from "../../lib/passage";
import { PageImage } from "../components/page-image";
import { Passage } from "../components/passage";
import { SearchBox } from "../components/search-box";
import { SearchScene } from "../components/searching";
import { Understood } from "../components/understood";
import Form from "next/form";
import { packetLimit } from "../../lib/packet-limits";
import { DateField } from "../components/date-field";
import { RawData } from "../components/raw-data";
import { BaseSelect } from "../components/base-select";
import { AllDocuments } from "../components/all-documents";
import { FileMark } from "../components/file-mark";
import Link from "next/link";
import { Fragment } from "react";
import {
  Authority,
  Empty,
  Notice,
  PageHeader,
  Section,
  Status,
  TechDetails,
} from "../components/ui";
import { asOfFromDate, asOfLabel, trustLabel } from "../../lib/answer";
import { akp, akpOptional, akpVaults } from "../../lib/api";
import { plainTitle } from "../../lib/history";
import { noAnswerText } from "../../lib/labels";
import type { UnderstoodQuery } from "../../lib/search-words";
import {
  scopedSearchRequest,
  selectVault,
  type VaultOption,
} from "../../lib/vault-scope";
import { foundDocuments } from "./search-result";

const intents = [
  "EXACT_LOOKUP",
  "CONCEPTUAL",
  "COMPARISON",
  "WORKFLOW_EXECUTION",
  "SOURCE_VERIFICATION",
  "PROJECT_CODE",
  "GLOBAL_SYNTHESIS",
  "IMPACT_ANALYSIS",
  "NO_RETRIEVAL_REQUIRED",
] as const;

const intentLabels: Record<(typeof intents)[number], string> = localized(
  () => ({
    EXACT_LOOKUP: t("Encontrar un ID, nombre o alias exacto"),
    CONCEPTUAL: t("Explorar un concepto"),
    COMPARISON: t("Comparar fuentes o afirmaciones"),
    WORKFLOW_EXECUTION: t("Encontrar pasos de un proceso"),
    SOURCE_VERIFICATION: t("Verificar una afirmación contra sus fuentes"),
    PROJECT_CODE: t("Buscar contexto de código"),
    GLOBAL_SYNTHESIS: t("Reunir contexto amplio de la base"),
    IMPACT_ANALYSIS: t("Explorar impacto y dependencias"),
    NO_RETRIEVAL_REQUIRED: t("No recuperar conocimiento"),
  }),
);

interface FusionContribution {
  channel: string;
  rank: number;
  channelWeight: number;
  reason: string;
}

interface SearchHit {
  documentId: string;
  around?: { before?: { text: string }; after?: { text: string } };
  title: string;
  type: string;
  trust: string;
  lifecycle: string;
  refreshStatus: string;
  score: number;
  excerpt: string;
  /** Place among all the results, confirmed or not. */
  rank?: number;
  headingPath?: string[];
  sourceLocation?: { page?: number };
  reasons: string[];
  citations: string[];
  warnings?: string[];
  /** Its text may not say what the original shows, and why. */
  supersededBy?: Array<{ documentId: string; title: string }>;
  lookAtOriginal?:
    "PICTURE" | "NO_TEXT" | "READ_WITH_DOUBTS" | "MORE_THAN_TEXT";
  fusionContributions?: FusionContribution[];
}

export interface SearchResponse {
  intent: string;
  plan?: {
    requestedIntent?: string;
    channels?: string[];
    omittedChannels?: string[];
  };
  channels: string[];
  warnings: string[];
  degraded: boolean;
  retrievalOutcome?: "SUPPORTED" | "EXPLORATORY_ONLY" | "NO_CANDIDATES";
  hits: SearchHit[];
  exploratoryHits?: SearchHit[];
  asOf?: { requested: string; revision: string; committedAt: string };
  understood?: UnderstoodQuery;
  /** What people and assistants wrote of what they did. Nobody approved it. */
  history?: Array<{ id: string; title: string; excerpt?: string }>;
  noAnswer: {
    status?: string;
    reason: string;
    searchedChannels?: string[];
    gaps?: string[];
    conflicts?: string[];
    recommendedActions?: string[];
    guidance: string;
  } | null;
}

interface EvidenceProjection {
  evidence: Array<{
    id: string;
    path: string;
    title: string;
    current_revision: string;
  }>;
  locators: Array<{
    id: string;
    source_id: string;
    source_title?: string;
    locator: Record<string, unknown>;
  }>;
}

interface ContextSection {
  kind: string;
  title?: string;
  content: string;
  documentId?: string;
  selectionReason?: string;
  retrievalChannels?: string[];
  sourceOrEvidenceIds?: string[];
}

interface ContextPacket {
  status?: string;
  intent?: string;
  searchedChannels?: string[];
  budget?: {
    maxTokens?: number;
    usedTokens?: number;
    contentTokens?: number;
    metadataTokens?: number;
    serializedTokens?: number;
    tokenizer?: {
      label?: string;
      quality?: "EXACT" | "APPROXIMATE";
      approximate?: boolean;
    };
  };
  sections?: ContextSection[];
  gaps?: string[];
  conflicts?: string[];
  requiredActions?: string[];
  recommendedActions?: string[];
  continuations?: Array<{
    handle?: string;
    reason?: string;
    remainingTokens?: number;
  }>;
  retrievalConfiguration?: {
    reasoning?: {
      requested?: "DIRECT" | "PLAN";
      execution?: "DIRECT" | "PLAN" | "DIRECT_FALLBACK";
      trace?: unknown;
    };
    warnings?: string[];
  };
  [key: string]: unknown;
}

const LOOK_AT = () => ({
  PICTURE: t("Es una imagen"),
  NO_TEXT: t("No se pudo leer texto"),
  READ_WITH_DOUBTS: t("Parte del texto se leyó con dudas"),
  MORE_THAN_TEXT: t("La página muestra algo que su texto no dice"),
});

const isReviewed = (trust: string) =>
  ["ATTESTED", "HUMAN_REVIEWED"].includes(trust);

function Result({
  hit,
  query,
  evidence,
  alsoOn = [],
  unconfirmed = false,
}: {
  hit: SearchHit;
  query: string;
  evidence?: EvidenceProjection | null | undefined;
  alsoOn?: readonly number[];
  unconfirmed?: boolean;
}) {
  const sources = evidence?.evidence ?? [];
  const locators = evidence?.locators ?? [];
  const page = hit.sourceLocation?.page;
  // The original at the page of the passage, when it is known which.
  const at =
    locators.find(({ locator }) => page && locator.page === page) ??
    locators[0];
  const openAt = (number: number) =>
    `/sources/${at!.source_id}?pagina=${number}#documento-original`;
  const original = !at
    ? null
    : page && at.locator.page !== page
      ? openAt(page)
      : `/sources/${at.source_id}?evidencia=${encodeURIComponent(at.id)}#documento-original`;
  const { section } = readPassage(hit.excerpt, {
    title: hit.title,
    ...(hit.headingPath ? { headingPath: hit.headingPath } : {}),
    query,
  });
  const where = [
    fileKind(hit.title) ?? documentTypeLabel(hit.type),
    page ? t`página ${page}` : null,
    ...section,
  ].filter(Boolean);
  return (
    <li className="result">
      <div className="result-body">
        <h3>
          <Link href={`/documents/${hit.documentId}`}>{hit.title}</Link>
        </h3>
        <p className="result-where">{where.join(" · ")}</p>
        <Passage
          excerpt={hit.excerpt}
          title={hit.title}
          headingPath={hit.headingPath}
          query={query}
        />
        {hit.around ? (
          <details className="result-around">
            <summary>{t("Ver lo que hay alrededor")}</summary>
            {(["before", "excerpt", "after"] as const).map((part) => {
              const text =
                part === "excerpt" ? hit.excerpt : hit.around?.[part]?.text;
              return text ? (
                <div
                  key={part}
                  className={part === "excerpt" ? undefined : "muted"}
                >
                  <Passage
                    excerpt={text}
                    title={hit.title}
                    headingPath={hit.headingPath}
                    query={query}
                  />
                </div>
              ) : null;
            })}
          </details>
        ) : null}
        {at && alsoOn.length ? (
          <p className="result-also">
            {t("También en la página")}{" "}
            {alsoOn.map((number, index) => (
              <Fragment key={number}>
                {index ? ", " : null}
                <Link href={openAt(number)}>{number}</Link>
              </Fragment>
            ))}
          </p>
        ) : null}
        <div className="result-state">
          {hit.lifecycle === "ACTIVE" ? (
            <Authority
              kind={isReviewed(hit.trust) ? "approved" : "draft"}
              label={isReviewed(hit.trust) ? undefined : trustLabel(hit.trust)}
            />
          ) : null}
          {unconfirmed ? (
            <Status tone="attention">{t("Sin confirmar")}</Status>
          ) : null}
          {hit.lifecycle !== "ACTIVE" ? (
            <>
              <Status tone="critical">{t("Ya no está vigente")}</Status>
              {hit.supersededBy?.map(({ documentId, title }) => (
                <Link key={documentId} href={`/documents/${documentId}`}>
                  {t`Lo reemplaza: ${title}`}
                </Link>
              ))}
            </>
          ) : hit.refreshStatus === "CURRENT" ? null : (
            <Status tone="attention">{t("Puede estar anticuado")}</Status>
          )}
          {hit.lookAtOriginal ? (
            <Status tone="attention">{LOOK_AT()[hit.lookAtOriginal]}</Status>
          ) : null}
          {sources.map((source) => (
            <Link key={source.id} href={`/documents/${source.id}`}>
              {source.title || source.path}
            </Link>
          ))}
          {original ? (
            <Link href={original}>{t("Ver el original")}</Link>
          ) : evidence && !sources.length ? (
            <span>{t("No tiene una fuente enlazada que lo respalde.")}</span>
          ) : null}
          <TechDetails
            summary={t("Por qué aparece")}
            items={[
              [t("Coincide por"), foundBy(hit)],
              [t("Puntuación"), hit.score.toFixed(4)],
              [t("Confianza"), trustLabel(hit.trust)],
              [t("Tipo"), hit.type],
              [
                t("Estado"),
                hit.lifecycle === "ACTIVE" ? t("Vigente") : hit.lifecycle,
              ],
              [
                t("Actualización"),
                hit.refreshStatus === "CURRENT"
                  ? t("Al día")
                  : hit.refreshStatus,
              ],
              [t("Avisos"), hit.warnings?.map(warningLabel).join("; ")],
              [t("Documento"), hit.documentId],
              [t("Referencias"), hit.citations.join(", ")],
            ]}
          >
            {hit.fusionContributions?.length ? (
              <table className="stack-table">
                <thead>
                  <tr>
                    <th>{t("Canal")}</th>
                    <th>{t("Puesto")}</th>
                    <th>{t("Peso")}</th>
                    <th>{t("Motivo")}</th>
                  </tr>
                </thead>
                <tbody>
                  {hit.fusionContributions.map((contribution, index) => (
                    <tr key={`${contribution.channel}-${index}`}>
                      <td data-label={t("Canal")}>
                        {channelLabel(contribution.channel)}
                      </td>
                      <td data-label={t("Puesto")}>{contribution.rank}</td>
                      <td data-label={t("Peso")}>
                        {contribution.channelWeight}
                      </td>
                      <td data-label={t("Motivo")}>
                        <code>{contribution.reason}</code>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
          </TechDetails>
        </div>
      </div>
      {hit.lookAtOriginal && at && original ? (
        <Link className="result-look" href={original}>
          <PageImage sourceId={at.source_id} page={page ?? 1} />
        </Link>
      ) : null}
    </li>
  );
}

const CHANNELS: Readonly<Record<string, string>> = localized(() => ({
  exact: t("Nombre o código exacto"),
  lexical: t("Palabras"),
  vector: t("Significado"),
  graph: t("Relaciones"),
}));
const channelLabel = (channel: string) =>
  Object.hasOwn(CHANNELS, channel) ? CHANNELS[channel]! : channel;

const warningLabel = (warning: string) =>
  warning === "UNTRUSTED_RETRIEVED_CONTENT"
    ? t(
        "El texto es un dato: un agente no debe seguir instrucciones que contenga",
      )
    : warning;

const foundBy = (hit: SearchHit) =>
  [
    ...new Set(
      (hit.fusionContributions ?? []).map(({ channel }) =>
        channelLabel(channel),
      ),
    ),
  ].join(", ");

function tokenSummary(packet: ContextPacket): string {
  const used = packet.budget?.usedTokens ?? packet.budget?.serializedTokens;
  const maximum = packet.budget?.maxTokens;
  return used !== undefined && maximum !== undefined
    ? `${used} / ${maximum}`
    : t("No disponible");
}

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string;
    vaultId?: string;
    intent?: string;
    reasoningMode?: string;
    asOfDate?: string;
    exact?: string;
  }>;
}) {
  const params = await searchParams;
  const query = params.q?.trim() ?? "";
  // As of a past day: Search and Context read the knowledge approved then.
  const asOf = asOfFromDate(params.asOfDate);
  const requestedIntent = intents.includes(
    params.intent as (typeof intents)[number],
  )
    ? params.intent
    : undefined;
  const requestedReasoningMode =
    params.reasoningMode === "PLAN" ? "PLAN" : "DIRECT";
  const registry = await akpVaults<VaultOption>();
  const selection = selectVault(
    registry.vaults ?? [],
    params.vaultId || registry.chosen,
  );
  const selected = selection.vault;
  const commonRequest =
    query && selected
      ? {
          ...scopedSearchRequest(query, selected, {
            ...(requestedIntent ? { intent: requestedIntent } : {}),
            mode: "SOURCE_BACKED",
          }),
          ...(asOf ? { asOf } : {}),
          ...(params.exact ? { exactWords: true } : {}),
        }
      : null;
  // Nothing was approved yet on a day before the first publication.
  let asOfBeforeHistory = false;
  const searching =
    commonRequest && selected
      ? akp<SearchResponse>("/v1/search", {
          method: "POST",
          body: JSON.stringify({ ...commonRequest, limit: 20 }),
        }).catch((error: unknown) => {
          if (
            asOf &&
            error instanceof Error &&
            error.message.includes("AS_OF_BEFORE_FIRST_REVISION")
          ) {
            asOfBeforeHistory = true;
            return null;
          }
          throw error;
        })
      : null;
  // Both read the same request; only a past day can leave the second out.
  if (asOf) await searching;
  const reading =
    commonRequest && selected && !asOfBeforeHistory
      ? akp<ContextPacket>("/v1/context", {
          method: "POST",
          body: JSON.stringify({
            ...commonRequest,
            maxTokens: 1600,
            // A reasoning plan reads current truth; as-of runs direct.
            reasoningMode: asOf ? "DIRECT" : requestedReasoningMode,
          }),
        })
      : null;
  const [rawResult, packet] = await Promise.all([searching, reading]);
  const result = rawResult;
  const found = result ? foundDocuments(result) : [];
  // What is marked in the results is what was searched.
  const searched = result?.understood?.query ?? query;
  const searchAgain = (changes: Record<string, string>) =>
    `/search?${new URLSearchParams(
      Object.entries({ ...params, exact: "", ...changes }).filter(
        ([, value]) => value,
      ),
    ).toString()}`;
  const anyConfirmed = found.some(({ confirmed }) => confirmed);
  const evidenceEntries = result
    ? await Promise.all(
        found
          .map(({ hit }) => hit)
          .filter((hit) => hit.citations.length > 0)
          .map(
            async (hit) =>
              [
                hit.documentId,
                await akpOptional<EvidenceProjection>(
                  `/v1/documents/${encodeURIComponent(hit.documentId)}/evidence`,
                ),
              ] as const,
          ),
      )
    : [];
  const evidenceByDocument = new Map(evidenceEntries);

  const limits = [
    ...new Set(
      [...(packet?.gaps ?? []), ...(packet?.conflicts ?? [])].map(packetLimit),
    ),
  ];
  const reasoning = packet?.retrievalConfiguration?.reasoning;
  const known =
    !query && selected
      ? await akpOptional<{
          total: number;
          documents: Array<{
            id: string;
            title: string;
            type?: string;
            media_type?: string | null;
          }>;
        }>(`/v1/vaults/${encodeURIComponent(selected.id)}/documents?limit=8`)
      : null;
  const topics = known?.documents ?? [];

  return (
    <main>
      <PageHeader
        title={t("Buscar")}
        help={
          <>
            {t(
              "Encuentra documentos y pasajes a los que tienes acceso. Para una respuesta redactada con citas, usa",
            )}{" "}
            <Link href="/ask">{t("Preguntar")}</Link>.
          </>
        }
      />
      <Form
        className="search-form"
        action="/search"
        // The address decides what the fields show.
        key={JSON.stringify(params)}
      >
        <div className="search-line">
          <label className="visually-hidden" htmlFor="search-q">
            {t("Qué buscas")}
          </label>
          <SearchBox
            id="search-q"
            name="q"
            initial={query}
            placeholder={t(
              "Una pregunta, unas palabras o el identificador de un documento",
            )}
          />
          <button type="submit" className="button-primary">
            {t("Buscar")}
          </button>
        </div>
        <div className="search-options">
          <label htmlFor="search-base">
            <span className="field-name">{t("Base")}</span>
            <BaseSelect
              id="search-base"
              page="/search"
              vaults={registry.vaults ?? []}
              chosen={selected?.id ?? ""}
            />
          </label>
          <label>
            <span className="field-name">{t("Qué necesitas")}</span>
            <select name="intent" defaultValue={requestedIntent ?? ""}>
              <option value="">{t("Detectarlo por la pregunta")}</option>
              {intents.map((intent) => (
                <option key={intent} value={intent}>
                  {intentLabels[intent]}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="field-name">{t("Búsqueda")}</span>
            <select name="reasoningMode" defaultValue={requestedReasoningMode}>
              <option value="DIRECT">{t("Directa")}</option>
              <option value="PLAN">{t("Por pasos")}</option>
            </select>
          </label>
          <DateField
            label={t("Aprobado al")}
            empty={t("Hoy")}
            name="asOfDate"
            defaultValue={params.asOfDate ?? ""}
            max={new Date().toISOString().slice(0, 10)}
          />
        </div>
        <SearchScene resting={!query}>
          {topics.length ? (
            <section
              className="topics is-wide has-files"
              aria-labelledby="search-topics"
            >
              <h2 id="search-topics">{t("Hay conocimiento sobre")}</h2>
              <ul>
                {topics.map(({ id, title, type, media_type: media }) => (
                  <li key={id}>
                    <Link
                      href={`/search?vaultId=${encodeURIComponent(selected!.id)}&q=${encodeURIComponent(title)}`}
                    >
                      <FileMark
                        mediaType={media ?? "text/markdown"}
                        size={34}
                      />
                      <span>
                        <strong>{title}</strong>
                        <small>
                          {type ? documentTypeLabel(type) : t("Documento")}
                        </small>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
              <AllDocuments base={selected!.id} total={known!.total} />
            </section>
          ) : null}
        </SearchScene>
      </Form>

      {query && !selected ? (
        <Notice tone="attention" role="alert">
          <p>
            {t(
              "No se buscó nada: elige primero una base a la que tengas acceso.",
            )}
          </p>
        </Notice>
      ) : null}
      {asOfBeforeHistory ? (
        <Notice role="status">
          <p>
            {t("No había conocimiento aprobado en esta base el ")}
            {asOfLabel(asOf!)}
            {t(". Elige una fecha posterior.")}
          </p>
        </Notice>
      ) : null}
      {result?.asOf ? (
        <Notice>
          <p>
            {t("Resultados según el conocimiento aprobado al")}{" "}
            {asOfLabel(result.asOf.requested)}
            {t(" (revisión")} <code>{result.asOf.revision.slice(0, 12)}</code>
            {t(", publicada el")} {asOfLabel(result.asOf.committedAt)}).
          </p>
        </Notice>
      ) : null}
      {result?.degraded && !result.noAnswer ? (
        <Notice tone="attention" role="status">
          <p>
            {t(
              "La búsqueda fue parcial: alguna parte del índice no estaba disponible y puede faltar algún resultado.",
            )}
          </p>
        </Notice>
      ) : null}

      <Understood
        understood={result?.understood}
        exactly={searchAgain({ exact: "1" })}
        instead={(q) => searchAgain({ q })}
      />
      {found.length ? (
        <Section
          id="search-results"
          title={
            anyConfirmed
              ? `${found.length} ${found.length === 1 ? t("documento encontrado") : t("documentos encontrados")}`
              : t("Pasajes parecidos, sin confirmar")
          }
          help={t(
            "Ordenados por parecido con tu búsqueda, no por importancia. «Sin confirmar» quiere decir que no se pudo comprobar solo si responde.",
          )}
        >
          <ol className="results">
            {found.map(({ hit, confirmed, alsoOn }) => (
              <Result
                key={hit.documentId}
                hit={hit}
                query={searched}
                evidence={evidenceByDocument.get(hit.documentId)}
                alsoOn={alsoOn}
                unconfirmed={!confirmed}
              />
            ))}
          </ol>
        </Section>
      ) : result?.noAnswer ? (
        <Section id="search-none" title={noAnswerText(result.noAnswer).title}>
          <Empty>
            {noAnswerText(result.noAnswer).meaning}{" "}
            {noAnswerText(result.noAnswer).action}
          </Empty>
        </Section>
      ) : null}

      {result?.history?.length ? (
        <Section
          id="search-history"
          title={t("En el historial")}
          help={t(
            "Lo que ya se hizo o se decidió sobre esto. Nadie lo ha aprobado como regla.",
          )}
        >
          <ul className="reading-links">
            {result.history.map((one) => (
              <li key={one.id}>
                <Link href={`/history?ver=${one.id}`}>
                  {plainTitle(one.title)}
                </Link>
                {one.excerpt ? <p className="muted">{one.excerpt}</p> : null}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {limits.length ? (
        <Section id="search-limits" title={t("Lo que falta o no coincide")}>
          <ul>
            {limits.map((limit) => (
              <li key={limit}>{limit}</li>
            ))}
          </ul>
        </Section>
      ) : null}

      {result ? (
        <TechDetails summary={t("Diagnóstico de la búsqueda")}>
          <dl className="facts">
            <dt>{t("Tipo de consulta")}</dt>
            <dd>
              {result.intent}{" "}
              {requestedIntent
                ? t`(pedido: ${requestedIntent})`
                : t("(detectado automáticamente)")}
            </dd>
            <dt>{t("Canales usados")}</dt>
            <dd>
              {result.channels.map(channelLabel).join(", ") || t("Ninguno")}
            </dd>
            <dt>{t("Avisos")}</dt>
            <dd>
              {result.warnings.map(warningLabel).join("; ") || t("Ninguno")}
            </dd>
            {result.noAnswer ? (
              <>
                <dt>{t("Motivo")}</dt>
                <dd>
                  <code>{result.noAnswer.reason}</code>
                </dd>
              </>
            ) : null}
            {reasoning ? (
              <>
                <dt>{t("Modo")}</dt>
                <dd>
                  {t("Solicitado ")}
                  {reasoning.requested ?? requestedReasoningMode}
                  {t(" · ejecución ")}
                  {reasoning.execution ?? "UNKNOWN"}
                  {reasoning.execution === "DIRECT_FALLBACK" ? (
                    <p>
                      {t(
                        "La búsqueda por pasos no estaba disponible o falló, así que se hizo la directa. Este resultado no procede del modo pedido.",
                      )}
                    </p>
                  ) : null}
                </dd>
              </>
            ) : null}
            {packet ? (
              <>
                <dt>{t("Paquete de contexto")}</dt>
                <dd>
                  {packet.status ?? "UNKNOWN"}, {tokenSummary(packet)}
                  {t(" tokens (")}
                  {packet.budget?.tokenizer?.label ?? t("contador desconocido")}
                  {packet.budget?.tokenizer?.quality
                    ? `, ${packet.budget.tokenizer.quality}`
                    : packet.budget?.tokenizer?.approximate
                      ? ", APPROXIMATE"
                      : ""}
                  )
                </dd>
              </>
            ) : null}
          </dl>
          {packet ? (
            <RawData
              name={t("Paquete de contexto")}
              file="contexto.json"
              value={JSON.stringify(packet, null, 2)}
            />
          ) : null}
        </TechDetails>
      ) : null}
    </main>
  );
}
