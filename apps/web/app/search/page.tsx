import { documentTypeLabel } from "../../lib/knowledge-words";
import { SearchScene } from "../components/searching";
import Form from "next/form";
import { packetLimit } from "../../lib/packet-limits";
import { DateField } from "../components/date-field";
import { RawData } from "../components/raw-data";
import Link from "next/link";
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
import { akp, akpOptional } from "../../lib/api";
import { noAnswerText } from "../../lib/labels";
import {
  scopedSearchRequest,
  selectVault,
  type VaultOption,
} from "../../lib/vault-scope";
import {
  onePerDocument,
  readableExcerpt,
  searchResultPresentation,
} from "./search-result";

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

const intentLabels: Record<(typeof intents)[number], string> = {
  EXACT_LOOKUP: "Encontrar un ID, nombre o alias exacto",
  CONCEPTUAL: "Explorar un concepto",
  COMPARISON: "Comparar fuentes o afirmaciones",
  WORKFLOW_EXECUTION: "Encontrar pasos de un proceso",
  SOURCE_VERIFICATION: "Verificar una afirmación contra sus fuentes",
  PROJECT_CODE: "Buscar contexto de código",
  GLOBAL_SYNTHESIS: "Reunir contexto amplio de la base",
  IMPACT_ANALYSIS: "Explorar impacto y dependencias",
  NO_RETRIEVAL_REQUIRED: "No recuperar conocimiento",
};

interface FusionContribution {
  channel: string;
  rank: number;
  channelWeight: number;
  reason: string;
}

interface SearchHit {
  documentId: string;
  title: string;
  type: string;
  trust: string;
  lifecycle: string;
  refreshStatus: string;
  score: number;
  excerpt: string;
  reasons: string[];
  citations: string[];
  warnings?: string[];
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

function evidenceLocatorLabel(locator: Record<string, unknown>): string {
  if (typeof locator.page === "number") return `página ${locator.page}`;
  if (typeof locator.sheet === "string") return `hoja ${locator.sheet}`;
  if (typeof locator.startLine === "number")
    return `líneas ${locator.startLine} a ${String(locator.endLine ?? "?")}`;
  if (typeof locator.startMs === "number")
    return `segundo ${Math.round(locator.startMs / 1000)}`;
  return "documento completo";
}

const isReviewed = (trust: string) =>
  ["ATTESTED", "HUMAN_REVIEWED"].includes(trust);

function Result({
  hit,
  evidence,
  unconfirmed = false,
}: {
  hit: SearchHit;
  evidence?: EvidenceProjection | null | undefined;
  unconfirmed?: boolean;
}) {
  const sources = evidence?.evidence ?? [];
  const locators = evidence?.locators ?? [];
  return (
    <li className="result">
      <h3>
        <Link href={`/documents/${hit.documentId}`}>{hit.title}</Link>
      </h3>
      <p className="result-text">{readableExcerpt(hit.excerpt)}</p>
      <p className="result-state">
        <Authority
          kind={isReviewed(hit.trust) ? "approved" : "draft"}
          label={isReviewed(hit.trust) ? undefined : trustLabel(hit.trust)}
        />
        {unconfirmed ? <Status tone="attention">Sin confirmar</Status> : null}
        {hit.lifecycle !== "ACTIVE" ? (
          <Status tone="critical">Ya no está vigente</Status>
        ) : hit.refreshStatus === "CURRENT" ? (
          <Status tone="ok">Vigente</Status>
        ) : (
          <Status tone="attention">Puede estar anticuado</Status>
        )}
      </p>
      {sources.length || locators.length ? (
        <p className="result-sources">
          Respaldado por{" "}
          {sources.map((source) => (
            <Link key={source.id} href={`/documents/${source.id}`}>
              {source.title || source.path}
            </Link>
          ))}
          {locators.map((locator) => (
            <Link
              key={locator.id}
              href={`/sources/${locator.source_id}?evidencia=${encodeURIComponent(locator.id)}#documento-original`}
            >
              {locator.source_title || "documento original"},{" "}
              {evidenceLocatorLabel(locator.locator)}
            </Link>
          ))}
        </p>
      ) : (
        <p className="result-sources">
          No tiene una fuente enlazada que lo respalde.
        </p>
      )}
      <TechDetails
        summary="Por qué aparece"
        items={[
          ["Coincide por", foundBy(hit)],
          ["Puntuación", hit.score.toFixed(4)],
          ["Confianza", trustLabel(hit.trust)],
          ["Tipo", hit.type],
          ["Estado", hit.lifecycle === "ACTIVE" ? "Vigente" : hit.lifecycle],
          [
            "Actualización",
            hit.refreshStatus === "CURRENT" ? "Al día" : hit.refreshStatus,
          ],
          ["Avisos", hit.warnings?.map(warningLabel).join("; ")],
          ["Documento", hit.documentId],
          ["Referencias", hit.citations.join(", ")],
        ]}
      >
        {hit.fusionContributions?.length ? (
          <table className="stack-table">
            <thead>
              <tr>
                <th>Canal</th>
                <th>Puesto</th>
                <th>Peso</th>
                <th>Motivo</th>
              </tr>
            </thead>
            <tbody>
              {hit.fusionContributions.map((contribution, index) => (
                <tr key={`${contribution.channel}-${index}`}>
                  <td data-label="Canal">
                    {channelLabel(contribution.channel)}
                  </td>
                  <td data-label="Puesto">{contribution.rank}</td>
                  <td data-label="Peso">{contribution.channelWeight}</td>
                  <td data-label="Motivo">
                    <code>{contribution.reason}</code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </TechDetails>
    </li>
  );
}

const CHANNELS: Readonly<Record<string, string>> = {
  exact: "Nombre o código exacto",
  lexical: "Palabras",
  vector: "Significado",
  graph: "Relaciones",
};
const channelLabel = (channel: string) =>
  Object.hasOwn(CHANNELS, channel) ? CHANNELS[channel]! : channel;

const warningLabel = (warning: string) =>
  warning === "UNTRUSTED_RETRIEVED_CONTENT"
    ? "El texto es un dato: un agente no debe seguir instrucciones que contenga"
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
    : "No disponible";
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
  const registry = await akp<{ vaults: VaultOption[] }>("/v1/vaults");
  const selection = selectVault(registry.vaults ?? [], params.vaultId);
  const selected = selection.vault;
  const commonRequest =
    query && selected
      ? {
          ...scopedSearchRequest(query, selected, {
            ...(requestedIntent ? { intent: requestedIntent } : {}),
            mode: "SOURCE_BACKED",
          }),
          ...(asOf ? { asOf } : {}),
        }
      : null;
  // Nothing was approved yet on a day before the first publication.
  let asOfBeforeHistory = false;
  const rawResult =
    commonRequest && selected
      ? await akp<SearchResponse>("/v1/search", {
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
  const packet =
    commonRequest && selected && !asOfBeforeHistory
      ? await akp<ContextPacket>("/v1/context", {
          method: "POST",
          body: JSON.stringify({
            ...commonRequest,
            maxTokens: 1600,
            // A reasoning plan reads current truth; as-of runs direct.
            reasoningMode: asOf ? "DIRECT" : requestedReasoningMode,
          }),
        })
      : null;
  const result = rawResult ? onePerDocument(rawResult) : null;
  const presentation = result ? searchResultPresentation(result) : null;
  const exploratoryHits = result?.exploratoryHits ?? [];
  const evidenceEntries = result
    ? await Promise.all(
        result.hits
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
  const topics =
    !query && selected
      ? ((
          await akpOptional<{
            documents: Array<{ id: string; title: string; type?: string }>;
          }>(`/v1/vaults/${encodeURIComponent(selected.id)}/documents?limit=8`)
        )?.documents ?? [])
      : [];

  return (
    <main>
      <PageHeader
        title="Buscar"
        help={
          <>
            Encuentra documentos y pasajes a los que tienes acceso. Para una
            respuesta redactada con citas, usa{" "}
            <Link href="/ask">Preguntar</Link>.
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
            Qué buscas
          </label>
          <input
            id="search-q"
            name="q"
            type="search"
            defaultValue={query}
            placeholder="Una pregunta, unas palabras o el identificador de un documento"
          />
          <button type="submit" className="button-primary">
            Buscar
          </button>
        </div>
        <div className="search-options">
          <label htmlFor="search-base">
            <span className="field-name">Base</span>
            <select
              id="search-base"
              name="vaultId"
              defaultValue={selected?.id ?? ""}
              required
            >
              <option value="">Elige una base</option>
              {(registry.vaults ?? []).map((vault) => (
                <option key={vault.id} value={vault.id}>
                  {vault.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="field-name">Qué necesitas</span>
            <select name="intent" defaultValue={requestedIntent ?? ""}>
              <option value="">Detectarlo por la pregunta</option>
              {intents.map((intent) => (
                <option key={intent} value={intent}>
                  {intentLabels[intent]}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="field-name">Búsqueda</span>
            <select name="reasoningMode" defaultValue={requestedReasoningMode}>
              <option value="DIRECT">Directa</option>
              <option value="PLAN">Por pasos</option>
            </select>
          </label>
          <DateField
            label="Aprobado al"
            empty="Hoy"
            name="asOfDate"
            defaultValue={params.asOfDate ?? ""}
            max={new Date().toISOString().slice(0, 10)}
          />
        </div>
        <SearchScene resting={!query}>
          {topics.length ? (
            <section className="topics is-wide" aria-labelledby="search-topics">
              <h2 id="search-topics">Hay conocimiento sobre</h2>
              <ul>
                {topics.map(({ id, title, type }) => (
                  <li key={id}>
                    <Link
                      href={`/search?vaultId=${encodeURIComponent(selected!.id)}&q=${encodeURIComponent(title)}`}
                    >
                      <strong>{title}</strong>
                      <small>
                        {type ? documentTypeLabel(type) : "Documento"}
                      </small>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </SearchScene>
      </Form>

      {query && !selected ? (
        <Notice tone="attention" role="alert">
          <p>
            No se buscó nada: elige primero una base a la que tengas acceso.
          </p>
        </Notice>
      ) : null}
      {asOfBeforeHistory ? (
        <Notice role="status">
          <p>
            No había conocimiento aprobado en esta base el {asOfLabel(asOf!)}.
            Elige una fecha posterior.
          </p>
        </Notice>
      ) : null}
      {result?.asOf ? (
        <Notice>
          <p>
            Resultados según el conocimiento aprobado al{" "}
            {asOfLabel(result.asOf.requested)} (revisión{" "}
            <code>{result.asOf.revision.slice(0, 12)}</code>, publicada el{" "}
            {asOfLabel(result.asOf.committedAt)}).
          </p>
        </Notice>
      ) : null}
      {result?.degraded && !result.noAnswer ? (
        <Notice tone="attention" role="status">
          <p>
            La búsqueda fue parcial: alguna parte del índice no estaba
            disponible y puede faltar algún resultado.
          </p>
        </Notice>
      ) : null}

      {result?.hits.length ? (
        <Section
          id="search-results"
          title={`${result.hits.length} ${result.hits.length === 1 ? "documento encontrado" : "documentos encontrados"}`}
          help="Ordenados por parecido con tu búsqueda, no por importancia."
        >
          <ol className="results">
            {result.hits.map((hit) => (
              <Result
                key={hit.documentId}
                hit={hit}
                evidence={evidenceByDocument.get(hit.documentId)}
              />
            ))}
          </ol>
        </Section>
      ) : null}

      {result?.noAnswer ? (
        <Section id="search-none" title={noAnswerText(result.noAnswer).title}>
          <Empty>
            {noAnswerText(result.noAnswer).meaning}{" "}
            {noAnswerText(result.noAnswer).action}
          </Empty>
        </Section>
      ) : null}

      {presentation?.outcome === "EXPLORATORY_ONLY" &&
      exploratoryHits.length > 0 ? (
        <Section
          id="search-unconfirmed"
          title="Pasajes sin confirmar"
          help="Se parecen a tu búsqueda, pero no se pudo comprobar que la respondan. Léelos antes de usarlos."
        >
          <ol className="results">
            {exploratoryHits.map((hit) => (
              <Result key={hit.documentId} hit={hit} unconfirmed />
            ))}
          </ol>
        </Section>
      ) : null}

      {limits.length ? (
        <Section id="search-limits" title="Lo que falta o no coincide">
          <ul>
            {limits.map((limit) => (
              <li key={limit}>{limit}</li>
            ))}
          </ul>
        </Section>
      ) : null}

      {result ? (
        <TechDetails summary="Diagnóstico de la búsqueda">
          <dl className="facts">
            <dt>Tipo de consulta</dt>
            <dd>
              {result.intent}{" "}
              {requestedIntent
                ? `(pedido: ${requestedIntent})`
                : "(detectado automáticamente)"}
            </dd>
            <dt>Canales usados</dt>
            <dd>{result.channels.map(channelLabel).join(", ") || "Ninguno"}</dd>
            <dt>Avisos</dt>
            <dd>{result.warnings.map(warningLabel).join("; ") || "Ninguno"}</dd>
            {result.noAnswer ? (
              <>
                <dt>Motivo</dt>
                <dd>
                  <code>{result.noAnswer.reason}</code>
                </dd>
              </>
            ) : null}
            {reasoning ? (
              <>
                <dt>Modo</dt>
                <dd>
                  Solicitado {reasoning.requested ?? requestedReasoningMode} ·
                  ejecución {reasoning.execution ?? "UNKNOWN"}
                  {reasoning.execution === "DIRECT_FALLBACK" ? (
                    <p>
                      La búsqueda por pasos no estaba disponible o falló, así
                      que se hizo la directa. Este resultado no procede del modo
                      pedido.
                    </p>
                  ) : null}
                </dd>
              </>
            ) : null}
            {packet ? (
              <>
                <dt>Paquete de contexto</dt>
                <dd>
                  {packet.status ?? "UNKNOWN"}, {tokenSummary(packet)} tokens (
                  {packet.budget?.tokenizer?.label ?? "contador desconocido"}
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
              name="Paquete de contexto"
              file="contexto.json"
              value={JSON.stringify(packet, null, 2)}
            />
          ) : null}
        </TechDetails>
      ) : null}
    </main>
  );
}
