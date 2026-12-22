import { noAnswerText } from "../../lib/labels";
import { asOfFromDate, asOfLabel } from "../../lib/answer";
import Link from "next/link";
import { akp, akpOptional } from "../../lib/api";
import { InfoTooltip } from "../components/info-tooltip";
import { onePerDocument, searchResultPresentation } from "./search-result";
import {
  scopedSearchRequest,
  selectVault,
  type VaultOption,
} from "../../lib/vault-scope";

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
  GLOBAL_SYNTHESIS: "Reunir contexto amplio del vault",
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
  const parts = [
    locator.kind ? String(locator.kind) : "evidence",
    typeof locator.page === "number" ? `p.${locator.page}` : null,
    typeof locator.sheet === "string" ? `sheet ${locator.sheet}` : null,
    typeof locator.startLine === "number"
      ? `lines ${locator.startLine}-${String(locator.endLine ?? "?")}`
      : null,
    typeof locator.startMs === "number"
      ? `${locator.startMs}-${String(locator.endMs ?? "?")} ms`
      : null,
  ].filter(Boolean);
  return parts.join(" · ");
}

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

  return (
    <main>
      <p className="muted">
        Encuentra documentos y pasajes a los que tienes acceso. Para una
        respuesta redactada con citas, usa Preguntar.
      </p>
      <h1>Encontrar fuentes</h1>
      <form className="card search-form-card">
        <div className="search-form-grid">
          <label className="form-field-label">
            <span className="form-label-title">
              Base de conocimiento
              <InfoTooltip text="Base en la que se busca." />
            </span>
            <select
              name="vaultId"
              defaultValue={selected?.id ?? ""}
              required
              className="form-select"
            >
              <option value="">Elige una base</option>
              {(registry.vaults ?? []).map((vault) => (
                <option key={vault.id} value={vault.id}>
                  {vault.name} ({vault.vault_key})
                </option>
              ))}
            </select>
          </label>
          <details className="search-advanced-control">
            <summary>Opciones avanzadas de búsqueda</summary>
            <label className="form-field-label">
              <span className="form-label-title">Tipo de consulta</span>
              <select
                name="intent"
                defaultValue={requestedIntent ?? ""}
                className="form-select"
              >
                <option value="">Detección automática</option>
                {intents.map((intent) => (
                  <option key={intent} value={intent}>
                    {intentLabels[intent]}
                  </option>
                ))}
              </select>
            </label>
            <label className="form-field-label">
              <span className="form-label-title">Modo de búsqueda</span>
              <select
                name="reasoningMode"
                defaultValue={requestedReasoningMode}
                className="form-select"
              >
                <option value="DIRECT">Directa</option>
                <option value="PLAN">
                  Por pasos, con vuelta a la directa si falla
                </option>
              </select>
            </label>
            <label className="form-field-label">
              <span className="form-label-title">Según lo aprobado al</span>
              <input
                type="date"
                name="asOfDate"
                defaultValue={params.asOfDate ?? ""}
                max={new Date().toISOString().slice(0, 10)}
                className="form-select"
                aria-describedby="search-as-of-help"
              />
              <small id="search-as-of-help">
                Vacío: el conocimiento de hoy.
              </small>
            </label>
          </details>
        </div>
        <div className="search-input-block">
          <label className="form-field-label">
            <span className="form-label-title">
              Qué buscas
              <InfoTooltip text="Una pregunta, unas palabras o el identificador exacto de un documento (por ejemplo, RULE-AUTH-001)." />
            </span>
            <div className="search-input-row">
              <input
                name="q"
                defaultValue={query}
                placeholder="Pregunta, palabras o identificador"
                aria-label="Consulta"
                className="search-query-input"
              />
              <button
                type="submit"
                className="action-button-primary search-submit-btn"
              >
                Buscar
              </button>
            </div>
          </label>
          <small className="muted form-field-example">
            Ejemplo: «¿Cuántas veces se reintenta una entrega?» o{" "}
            <code>RULE-EVENT-001</code>
          </small>
        </div>
      </form>

      {query && !selected ? (
        <div className="card" role="alert">
          La consulta no se ejecutó: {selection.status}.
        </div>
      ) : null}

      {asOfBeforeHistory ? (
        <p className="card" role="status" style={{ marginTop: 16 }}>
          No había conocimiento aprobado en esta base el {asOfLabel(asOf!)}.
          Elige una fecha posterior.
        </p>
      ) : null}

      {result?.asOf ? (
        <p className="card" role="note" style={{ marginTop: 16 }}>
          Resultados según el conocimiento aprobado al{" "}
          {asOfLabel(result.asOf.requested)} (revisión{" "}
          <code>{result.asOf.revision.slice(0, 12)}</code>, publicada el{" "}
          {asOfLabel(result.asOf.committedAt)}).
        </p>
      ) : null}

      {result && !result.noAnswer ? (
        <section className="card" role="status" style={{ marginTop: 16 }}>
          <h2>
            {result.hits.length ? "Fuentes encontradas" : "Sin coincidencias"}
          </h2>
          <p>
            {result.degraded
              ? "La búsqueda fue parcial: alguna parte del índice no estaba disponible. Revisa los límites antes de usar estas fuentes."
              : "Ordenadas por parecido con tu búsqueda. El orden no indica que estén aprobadas ni que respondan."}
          </p>
        </section>
      ) : null}

      {result ? (
        <details className="card" style={{ marginTop: 16 }}>
          <summary>Ver el diagnóstico técnico de la búsqueda</summary>
          <div className="grid" style={{ marginTop: 12 }}>
            <div className="card">
              <span className="muted">Consulta</span>
              <p>{query}</p>
            </div>
            <div className="card">
              <span className="muted">Tipo de consulta</span>
              <p>{result.intent}</p>
              <small>
                {requestedIntent
                  ? `Solicitado: ${requestedIntent}`
                  : "Detectado automáticamente"}
              </small>
            </div>
            <div className="card">
              <span className="muted">Canales usados</span>
              <p>{result.channels.join(" · ") || "—"}</p>
            </div>
            <div className="card">
              <span className="muted">Estado técnico</span>
              <p>{result.degraded ? "Parcial" : "Completo"}</p>
              <small>
                {result.warnings.join(" · ") || "Sin degradaciones"}
              </small>
            </div>
          </div>
        </details>
      ) : null}

      {result?.noAnswer ? (
        <section className="card" role="status" style={{ marginTop: 16 }}>
          <h2>{noAnswerText(result.noAnswer).title}</h2>
          <p>{noAnswerText(result.noAnswer).meaning}</p>
          <p>{noAnswerText(result.noAnswer).action}</p>
          <details>
            <summary>Detalle técnico</summary>
            <p>
              <code>{result.noAnswer.reason}</code>
            </p>
            {(result.noAnswer.gaps ?? []).map((gap) => (
              <p className="muted" key={gap}>
                {gap}
              </p>
            ))}
          </details>
        </section>
      ) : null}

      {presentation?.outcome === "EXPLORATORY_ONLY" &&
      exploratoryHits.length > 0 ? (
        <section className="card" role="status" style={{ marginTop: 16 }}>
          <h2>Pasajes sin confirmar</h2>
          <p>
            Se parecen a tu búsqueda, pero no se pudo comprobar que la
            respondan. Ábrelos para leerlos antes de usarlos.
          </p>
          {exploratoryHits.map((hit, index) => (
            <article
              key={`exploratory-${hit.documentId}`}
              style={{ marginTop: index === 0 ? 12 : 20 }}
            >
              <p className="muted">Pasaje sin confirmar {index + 1}</p>
              <h3>
                <Link href={`/documents/${hit.documentId}`}>{hit.title}</Link>
              </h3>
              <p>{hit.excerpt}</p>
              <small className="muted">
                Sin confirmar · puntuación {hit.score.toFixed(4)}
                {hit.fusionContributions?.length
                  ? ` · canales ${hit.fusionContributions
                      .map((entry) => entry.channel)
                      .join(" · ")}`
                  : ""}
              </small>
            </article>
          ))}
        </section>
      ) : null}

      {result?.hits.length ? <h2>Fuentes recuperadas</h2> : null}
      {result?.hits.map((hit, index) => {
        const evidence = evidenceByDocument.get(hit.documentId);
        return (
          <article
            className="card"
            key={hit.documentId}
            style={{ marginTop: 16 }}
          >
            <p className="muted">Fuente {index + 1}</p>
            <h3>
              <Link href={`/documents/${hit.documentId}`}>{hit.title}</Link>
            </h3>
            <p className="muted">
              {hit.lifecycle === "ACTIVE" ? "Vigente" : "Estado especial"} ·{" "}
              {hit.refreshStatus === "CURRENT"
                ? "actualizada"
                : "actualización pendiente o degradada"}
            </p>
            <p>{hit.excerpt}</p>
            <details>
              <summary>Por qué apareció esta fuente</summary>
              <p className="muted">
                puntuación {hit.score.toFixed(4)} · tipo {hit.type} · confianza{" "}
                {hit.trust} · estado {hit.lifecycle} · vigencia{" "}
                {hit.refreshStatus}
              </p>
              <p className="muted">{hit.reasons.join(" · ")}</p>
              {hit.fusionContributions?.length ? (
                <table>
                  <thead>
                    <tr>
                      <th>Canal</th>
                      <th>Puesto</th>
                      <th>Peso</th>
                      <th>Motivo</th>
                    </tr>
                  </thead>
                  <tbody>
                    {hit.fusionContributions.map((contribution) => (
                      <tr key={`${hit.documentId}-${contribution.channel}`}>
                        <td>{contribution.channel}</td>
                        <td>{contribution.rank}</td>
                        <td>{contribution.channelWeight}</td>
                        <td>{contribution.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : null}
              {hit.warnings?.length ? (
                <p className="muted">Avisos: {hit.warnings.join(" · ")}</p>
              ) : null}
            </details>
            <div>
              <strong>Fuentes que lo respaldan:</strong>
              {(evidence?.evidence.length ?? 0) > 0 ||
              (evidence?.locators.length ?? 0) > 0 ? (
                <>
                  <ul>
                    {evidence?.evidence.map((citation) => (
                      <li key={`document-${citation.id}`}>
                        <Link href={`/documents/${citation.id}`}>
                          {citation.title || citation.path}
                        </Link>{" "}
                        <small className="muted">
                          {citation.path}@{citation.current_revision}
                        </small>
                      </li>
                    ))}
                    {evidence?.locators.map((locator) => (
                      <li key={`evidence-${locator.id}`}>
                        <Link
                          href={`/sources/${locator.source_id}?evidencia=${encodeURIComponent(locator.id)}#documento-original`}
                        >
                          {locator.source_title ||
                            `evidencia ${locator.id.slice(0, 8)}`}
                        </Link>{" "}
                        <small className="muted">
                          {evidenceLocatorLabel(locator.locator)}
                        </small>
                      </li>
                    ))}
                  </ul>
                  <small className="muted">
                    Referencias del ranking: {hit.citations.join(" · ")}
                  </small>
                </>
              ) : (
                <p className="muted">
                  {hit.citations.length
                    ? hit.citations.join(" · ")
                    : "Sin referencias"}
                </p>
              )}
            </div>
          </article>
        );
      })}

      {packet?.retrievalConfiguration?.reasoning ? (
        <section className="card" role="status" style={{ marginTop: 16 }}>
          <h2>Modo de búsqueda usado</h2>
          <p>
            Solicitado{" "}
            <strong>
              {packet.retrievalConfiguration.reasoning.requested ??
                requestedReasoningMode}
            </strong>{" "}
            · ejecución{" "}
            <strong>
              {packet.retrievalConfiguration.reasoning.execution ?? "UNKNOWN"}
            </strong>
          </p>
          {packet.retrievalConfiguration.reasoning.execution ===
          "DIRECT_FALLBACK" ? (
            <p>
              La búsqueda por pasos no estaba disponible o falló, así que se
              hizo la directa. Este resultado no procede del modo pedido.
            </p>
          ) : (
            <p className="muted">Se usó el modo pedido.</p>
          )}
        </section>
      ) : null}

      {packet &&
      ((packet.gaps ?? []).length > 0 ||
        (packet.conflicts ?? []).length > 0) ? (
        <section className="card" role="note" style={{ marginTop: 16 }}>
          <h2>Límites del contexto recuperado</h2>
          {(packet.gaps ?? []).map((gap) => (
            <p key={`visible-gap-${gap}`}>Falta: {gap}</p>
          ))}
          {(packet.conflicts ?? []).map((conflict) => (
            <p key={`visible-conflict-${conflict}`}>Conflicto: {conflict}</p>
          ))}
        </section>
      ) : null}

      {packet ? (
        <details className="card" style={{ marginTop: 16 }}>
          <summary>Ver el paquete de contexto (técnico)</summary>
          <section style={{ marginTop: 12 }}>
            <h2>Paquete de contexto</h2>
            <div className="grid">
              <div className="card">
                <span className="muted">Estado</span>
                <p>{packet.status ?? "UNKNOWN"}</p>
              </div>
              <div className="card">
                <span className="muted">Presupuesto</span>
                <p>{tokenSummary(packet)} tokens</p>
                <small>
                  {packet.budget?.tokenizer?.label ?? "tokenizer desconocido"}
                  {packet.budget?.tokenizer?.quality
                    ? ` · ${packet.budget.tokenizer.quality}`
                    : packet.budget?.tokenizer?.approximate
                      ? " · APPROXIMATE"
                      : ""}
                </small>
              </div>
              <div className="card">
                <span className="muted">Canales buscados</span>
                <p>{(packet.searchedChannels ?? []).join(" · ") || "—"}</p>
              </div>
            </div>

            {(packet.sections ?? []).map((section, index) => (
              <article
                className="card"
                key={`${section.kind}-${index}`}
                style={{ marginTop: 16 }}
              >
                <p>
                  <span className="badge">{section.kind}</span>
                  {(section.retrievalChannels ?? []).map((channel) => (
                    <span className="badge" key={channel}>
                      {channel}
                    </span>
                  ))}
                </p>
                <h3>
                  {section.documentId ? (
                    <Link href={`/documents/${section.documentId}`}>
                      {section.title ?? section.documentId}
                    </Link>
                  ) : (
                    (section.title ?? `Sección ${index + 1}`)
                  )}
                </h3>
                <p>{section.content}</p>
                <small>{section.selectionReason ?? ""}</small>
              </article>
            ))}

            <div className="grid" style={{ marginTop: 16 }}>
              <div className="card">
                <h3>Lo que falta</h3>
                {(packet.gaps ?? []).length ? (
                  <ul>
                    {packet.gaps?.map((gap) => (
                      <li key={gap}>{gap}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted">No falta nada conocido.</p>
                )}
              </div>
              <div className="card">
                <h3>Conflictos</h3>
                {(packet.conflicts ?? []).length ? (
                  <ul>
                    {packet.conflicts?.map((conflict) => (
                      <li key={conflict}>{conflict}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted">Sin conflictos reportados.</p>
                )}
              </div>
            </div>

            {(packet.continuations ?? []).length ? (
              <div className="card" style={{ marginTop: 16 }}>
                <h3>Continuaciones</h3>
                <ul>
                  {packet.continuations?.map((continuation, index) => (
                    <li key={continuation.handle ?? index}>
                      <code>{continuation.handle ?? "continuation"}</code> —{" "}
                      {continuation.reason ?? "más contexto disponible"}
                      {continuation.remainingTokens !== undefined
                        ? ` · ${continuation.remainingTokens} tokens restantes`
                        : ""}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <details style={{ marginTop: 16 }}>
              <summary>Ver el JSON del paquete</summary>
              <pre>{JSON.stringify(packet, null, 2)}</pre>
            </details>
          </section>
        </details>
      ) : null}
    </main>
  );
}
