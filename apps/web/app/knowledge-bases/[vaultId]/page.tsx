import Link from "next/link";
import { notFound } from "next/navigation";
import { akp, akpOptional } from "../../../lib/api";
import { trustLabel, isReviewed } from "../../../lib/answer";
import {
  formatDate,
  indexState,
  pageNumber,
  retrievalChannels,
  type IndexRevision,
} from "../../../lib/knowledge-base";
import {
  HYBRID_CHANNELS,
  HYBRID_CHANNEL_LABELS,
  isSuccessCode,
  resultMessage,
  type RetrievalCapabilities,
  type RetrievalSettings,
} from "../../../lib/settings";
import {
  overrideScreening,
  reindexVault,
  saveRetrievalSettings,
} from "./actions";

interface Vault {
  id: string;
  space_id: string;
  name: string;
  vault_key: string;
  read_only: boolean;
}

interface DocumentRow {
  id: string;
  path: string;
  title: string;
  type: string;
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
  rerankTrace?: { postRank?: number };
}

const PAGE_SIZE = 25;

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
  const { vaults } = await akp<{ vaults: Vault[] }>("/v1/vaults");
  const vault = vaults.find((item) => item.id === vaultId);
  if (!vault) notFound();
  const indexes = await akpOptional<{ indexes: IndexRevision[] }>(
    "/v1/indexes",
  );
  const state = indexState(
    indexes?.indexes.find((i) => i.vault_id === vault.id),
  );
  const base = `/knowledge-bases/${encodeURIComponent(vault.id)}`;

  return (
    <main id="main-content" className="kb-page">
      <header className="kb-header">
        <div>
          <h1>{vault.name}</h1>
          <p>
            <span className={`kb-state is-${state.tone}`}>{state.label}</span>{" "}
            {state.detail}
          </p>
        </div>
        <div className="kb-actions">
          <Link
            className="kb-action is-secondary"
            href={`/ingest?vaultId=${encodeURIComponent(vault.id)}`}
          >
            Añadir fuentes
          </Link>
          <Link
            className="kb-action"
            href={`/ask?vaultId=${encodeURIComponent(vault.id)}`}
          >
            Preguntar a esta base
          </Link>
        </div>
      </header>
      <div className="kb-tabs" role="tablist" aria-label="Vistas de la base">
        <Link
          role="tab"
          aria-selected={tab === "documents"}
          className={tab === "documents" ? "is-active" : undefined}
          href={base}
        >
          Documentos
        </Link>
        <Link
          role="tab"
          aria-selected={tab === "retrieval"}
          className={tab === "retrieval" ? "is-active" : undefined}
          href={`${base}?tab=retrieval`}
        >
          Prueba de recuperación
        </Link>
        <Link
          role="tab"
          aria-selected={tab === "settings"}
          className={tab === "settings" ? "is-active" : undefined}
          href={`${base}?tab=settings`}
        >
          Configuración
        </Link>
        <Link
          role="tab"
          aria-selected={tab === "security"}
          className={tab === "security" ? "is-active" : undefined}
          href={`${base}?tab=security`}
        >
          Seguridad
        </Link>
      </div>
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
          question={(query.test ?? "").trim()}
          base={base}
        />
      ) : tab === "settings" ? (
        <Settings vault={vault} result={query.result} />
      ) : (
        <Security vault={vault} result={query.result} />
      )}
    </main>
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
    <section aria-label="Documentos">
      <form className="kb-filter" action={base} method="get">
        <label htmlFor="kb-q">Filtrar por ruta o título</label>
        <input
          id="kb-q"
          name="q"
          defaultValue={filter}
          placeholder="Por ejemplo: architecture"
        />
        <button type="submit">Filtrar</button>
      </form>
      <p className="kb-count">
        {list.total} documento{list.total === 1 ? "" : "s"}
        {filter ? ` que contienen «${filter}»` : ""}
      </p>
      {list.documents.length ? (
        <table className="kb-table">
          <thead>
            <tr>
              <th scope="col">Documento</th>
              <th scope="col">Tipo</th>
              <th scope="col">Estado</th>
              <th scope="col">Actualizado</th>
            </tr>
          </thead>
          <tbody>
            {list.documents.map((doc) => (
              <tr key={doc.id}>
                <td>
                  <Link
                    className="kb-path"
                    href={`/knowledge/${encodeURIComponent(doc.id)}`}
                  >
                    {doc.path}
                  </Link>
                </td>
                <td>{doc.type}</td>
                <td>
                  <span
                    className={
                      isReviewed(doc.trust_tier)
                        ? "kb-trust"
                        : "kb-trust is-unreviewed"
                    }
                  >
                    {trustLabel(doc.trust_tier)}
                  </span>
                  {doc.lifecycle !== "ACTIVE"
                    ? ` · ${doc.lifecycle.toLowerCase()}`
                    : ""}
                </td>
                <td>{formatDate(doc.updated_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="kb-empty">No hay documentos que coincidan.</p>
      )}
      {pages > 1 ? (
        <nav className="kb-pager" aria-label="Páginas">
          {page > 1 ? (
            <Link href={pageLink(page - 1)}>Anterior</Link>
          ) : (
            <span />
          )}
          <span>
            Página {page} de {pages}
          </span>
          {page < pages ? (
            <Link href={pageLink(page + 1)}>Siguiente</Link>
          ) : (
            <span />
          )}
        </nav>
      ) : null}
    </section>
  );
}

async function RetrievalTest({
  vault,
  question,
  base,
}: {
  vault: Vault;
  question: string;
  base: string;
}) {
  const result = question
    ? await akp<{ hits?: Hit[]; exploratoryHits?: Hit[] }>("/v1/search", {
        method: "POST",
        body: JSON.stringify({
          query: question,
          spaceId: vault.space_id,
          vaultId: vault.id,
          vaultIds: [],
          federated: false,
          limit: 10,
        }),
      })
    : null;
  const hits = result
    ? [...(result.hits ?? []), ...(result.exploratoryHits ?? [])]
        .sort(
          (a, b) =>
            (a.rerankTrace?.postRank ?? Number.MAX_SAFE_INTEGER) -
              (b.rerankTrace?.postRank ?? Number.MAX_SAFE_INTEGER) ||
            b.score - a.score,
        )
        .slice(0, 10)
    : [];
  return (
    <section aria-label="Prueba de recuperación">
      <p className="kb-help">
        Comprueba qué fragmentos llegarían a una respuesta para una pregunta, en
        qué orden y por qué canal se encontraron. No genera respuesta.
      </p>
      <form className="kb-filter" action={base} method="get">
        <input type="hidden" name="tab" value="retrieval" />
        <label htmlFor="kb-test">Pregunta de prueba</label>
        <input
          id="kb-test"
          name="test"
          defaultValue={question}
          placeholder="Escribe una pregunta"
        />
        <button type="submit">Probar</button>
      </form>
      {result ? (
        hits.length ? (
          <ol className="kb-hits">
            {hits.map((hit, index) => (
              <li key={`${hit.documentId}:${hit.unitId ?? index}`}>
                <div className="kb-hit-head">
                  <span className="kb-rank">{index + 1}</span>
                  <Link
                    className="kb-path"
                    href={`/knowledge/${encodeURIComponent(hit.documentId)}`}
                  >
                    {hit.document?.path ?? hit.title}
                  </Link>
                  <span
                    className={
                      isReviewed(hit.trust)
                        ? "kb-trust"
                        : "kb-trust is-unreviewed"
                    }
                  >
                    {trustLabel(hit.trust)}
                  </span>
                </div>
                <p className="kb-excerpt">{hit.excerpt}</p>
                <p className="kb-channels">
                  {retrievalChannels(hit.reasons).join(" · ") ||
                    "Sin canal registrado"}
                </p>
              </li>
            ))}
          </ol>
        ) : (
          <p className="kb-empty">
            Ningún fragmento autorizado coincide con la pregunta.
          </p>
        )
      ) : null}
    </section>
  );
}

const TRUST_OPTIONS = [
  ["", "Cualquier documento (avisa si cita no revisados)"],
  ["MACHINE_SUPPORTED", "Al menos respaldado por máquina"],
  ["HUMAN_REVIEWED", "Solo revisados por una persona"],
  ["ATTESTED", "Solo atestiguados"],
] as const;

async function Settings({
  vault,
  result,
}: {
  vault: Vault;
  result: string | undefined;
}) {
  const { settings, capabilities } = await akp<{
    settings: RetrievalSettings;
    capabilities: RetrievalCapabilities;
  }>(`/v1/vaults/${encodeURIComponent(vault.id)}/retrieval-settings`);
  const message = resultMessage(result);
  const embedding = settings.embedding;
  const ollama =
    embedding?.providerKind === "OLLAMA_LOCAL" ? embedding : undefined;
  const rerankMode = settings.rerank
    ? settings.rerank.enabled
      ? "on"
      : "off"
    : "";
  const lexicalDefault =
    capabilities.deploymentLexicalRanking === "BM25"
      ? "BM25"
      : "todos los términos";
  return (
    <section aria-label="Configuración" className="settings-page">
      <p className="kb-help">
        Valores predeterminados de esta base para la búsqueda y las respuestas.
        Una consulta puede fijar otros valores; si los deja vacíos, se usan
        estos. Solo un administrador de toda la base puede cambiarlos y cada
        cambio queda en la auditoría.
      </p>
      {message ? (
        <p
          role="status"
          className={
            isSuccessCode(result)
              ? "settings-result is-ok"
              : "settings-result is-error"
          }
        >
          {message}
        </p>
      ) : null}
      <form action={saveRetrievalSettings} className="settings-form">
        <input type="hidden" name="vaultId" value={vault.id} />
        <fieldset>
          <legend>Modelo de embeddings</legend>
          <p className="kb-help">
            El modelo con el que esta base convierte sus fragmentos en vectores
            para buscar por significado. Cambiarlo requiere reindexar la base;
            hasta que el índice nuevo esté completo, la búsqueda sigue con el
            actual.
          </p>
          <label>
            Proveedor
            <select
              name="embeddingProvider"
              defaultValue={
                embedding?.providerKind === "OLLAMA_LOCAL" ? "OLLAMA_LOCAL" : ""
              }
            >
              <option value="">Del despliegue</option>
              <option value="OLLAMA_LOCAL">Modelo local (Ollama)</option>
            </select>
          </label>
          <label>
            Modelo
            <input
              name="embeddingModel"
              defaultValue={ollama?.model ?? ""}
              placeholder="bge-m3:latest"
            />
          </label>
          <label>
            Digest del modelo
            <input
              name="embeddingDigest"
              defaultValue={ollama?.modelDigest ?? ""}
              placeholder="64 caracteres hexadecimales (ollama list)"
              pattern="[a-fA-F0-9]{64}"
            />
          </label>
          <label>
            Servidor local
            <select
              name="embeddingBaseUrl"
              defaultValue={ollama?.baseUrl ?? "http://127.0.0.1:11434"}
            >
              <option value="http://127.0.0.1:11434">127.0.0.1:11434</option>
              <option value="http://127.0.0.1:11439">127.0.0.1:11439</option>
            </select>
          </label>
          <label>
            Dimensiones
            <input
              name="embeddingDimensions"
              type="number"
              min={1}
              max={2000}
              defaultValue={ollama?.dimensions ?? ""}
            />
          </label>
        </fieldset>
        <fieldset>
          <legend>Recuperación</legend>
          <label>
            Coincidencia léxica
            <select
              name="lexicalRanking"
              defaultValue={settings.lexicalRanking ?? ""}
            >
              <option value="">Del despliegue ({lexicalDefault})</option>
              <option value="BM25">
                BM25: puntúa por términos raros aunque falten otros
              </option>
              <option value="ALL_TERMS">
                Todos los términos: solo fragmentos que los contienen todos
              </option>
            </select>
          </label>
          <label>
            Reordenación
            <select
              name="rerank"
              defaultValue={rerankMode}
              disabled={!capabilities.rerankAvailable}
            >
              <option value="">Del despliegue</option>
              <option value="on">Activada</option>
              <option value="off">Desactivada</option>
            </select>
          </label>
          <label>
            Candidatos a reordenar
            <input
              name="rerankCandidates"
              type="number"
              min={1}
              max={capabilities.maxRerankCandidates}
              defaultValue={settings.rerank?.candidates ?? ""}
              placeholder={String(
                capabilities.deploymentRerankCandidates ??
                  capabilities.maxRerankCandidates,
              )}
              disabled={!capabilities.rerankAvailable}
            />
          </label>
          {!capabilities.rerankAvailable ? (
            <p className="settings-help">
              Este despliegue no tiene reordenador configurado.
            </p>
          ) : null}
          <label>
            Fusión de canales
            <select
              name="hybridFusion"
              defaultValue={settings.hybrid?.fusion ?? ""}
            >
              <option value="">Ponderada (predeterminado)</option>
              <option value="WEIGHTED_RRF">
                Ponderada: cada canal pesa lo que indique abajo
              </option>
              <option value="RRF">Sin pesos: todos los canales iguales</option>
            </select>
          </label>
          <label>
            Pesos por pregunta (alfa adaptativo)
            <select
              name="adaptiveAlpha"
              defaultValue={
                settings.hybrid?.adaptiveAlpha === undefined
                  ? ""
                  : settings.hybrid.adaptiveAlpha
                    ? "on"
                    : "off"
              }
            >
              <option value="">Desactivado (predeterminado)</option>
              <option value="on">
                Activado: códigos, citas y cifras pesan más en léxico; las
                preguntas largas, en semántico
              </option>
              <option value="off">Desactivado</option>
            </select>
          </label>
          {HYBRID_CHANNELS.map((channel) => (
            <label key={channel}>
              Peso {HYBRID_CHANNEL_LABELS[channel]}
              <input
                name={`weight_${channel}`}
                type="number"
                step="0.1"
                min={0.1}
                max={10}
                defaultValue={settings.hybrid?.weights?.[channel] ?? ""}
                placeholder={String(
                  capabilities.deploymentHybrid?.weights[channel] ?? "",
                )}
              />
            </label>
          ))}
          <p className="settings-help">
            Subir el peso léxico frente al semántico favorece las palabras
            exactas (códigos, siglas como B2B); subir el semántico favorece el
            significado aunque cambien las palabras. Vacío usa el valor del
            despliegue.
          </p>
        </fieldset>
        <fieldset>
          <legend>Agentes</legend>
          <label>
            Confianza mínima para agentes
            <select
              name="agentMinimumTrust"
              defaultValue={settings.agents?.minimumTrust ?? ""}
            >
              {TRUST_OPTIONS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Documentos marcados, para agentes
            <select
              name="agentFlaggedSources"
              defaultValue={settings.agents?.flaggedSources ?? ""}
            >
              <option value="">Dejarlos fuera (predeterminado)</option>
              <option value="EXCLUDE">Dejarlos fuera</option>
            </select>
          </label>
          <p className="settings-help">
            Lo aplica el servidor en búsqueda, contexto y respuestas a cada
            agente con su propia identidad: un agente puede pedir contenido más
            estricto, nunca más laxo. Las personas no se ven afectadas.
          </p>
        </fieldset>
        <fieldset>
          <legend>Respuestas</legend>
          <label>
            Pasajes por respuesta
            <input
              name="contextPassages"
              type="number"
              min={1}
              max={8}
              defaultValue={settings.answer?.contextPassages ?? ""}
              placeholder="4"
            />
          </label>
          <label>
            Confianza mínima de las fuentes
            <select
              name="minimumTrust"
              defaultValue={settings.answer?.minimumTrust ?? ""}
            >
              {TRUST_OPTIONS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Reintento enfocado
            <select
              name="focusedRetry"
              defaultValue={
                settings.answer?.focusedRetry === undefined
                  ? ""
                  : settings.answer.focusedRetry
                    ? "on"
                    : "off"
              }
            >
              <option value="">Activado (predeterminado)</option>
              <option value="on">Activado</option>
              <option value="off">Desactivado</option>
            </select>
          </label>
          <p className="settings-help">
            Si el primer intento se abstiene, el reintento vuelve a preguntar
            solo con el documento principal. Cuesta una segunda llamada al
            modelo.
          </p>
          <label>
            Documentos marcados por el revisor de fuentes
            <select
              name="flaggedSources"
              defaultValue={settings.answer?.flaggedSources ?? ""}
            >
              <option value="">Citarlos con aviso (predeterminado)</option>
              <option value="WARN">Citarlos con aviso</option>
              <option value="EXCLUDE">Dejarlos fuera de las respuestas</option>
            </select>
          </label>
        </fieldset>
        <div className="settings-actions">
          <button type="submit">Guardar</button>
        </div>
      </form>
      <form action={reindexVault} className="settings-form">
        <input type="hidden" name="vaultId" value={vault.id} />
        <input type="hidden" name="spaceId" value={vault.space_id} />
        <button type="submit">Reindexar esta base</button>
      </form>
      <p className="settings-help">
        El modelo que redacta las respuestas se elige por espacio en{" "}
        <Link
          href={`/admin/models?space=${encodeURIComponent(vault.space_id)}`}
        >
          Administración · Modelos
        </Link>
        .
      </p>
    </section>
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
    <section aria-label="Seguridad" className="settings-page">
      <p className="kb-help">
        El revisor de fuentes lee cada documento nuevo o modificado y marca el
        texto que intenta dar órdenes a los agentes que lo lean. Marcar no borra
        ni cambia nada: las respuestas citan esos documentos con aviso o, si la
        base lo pide en Configuración, los dejan fuera.
      </p>
      {message ? (
        <p
          role="status"
          className={
            isSuccessCode(result)
              ? "settings-result is-ok"
              : "settings-result is-error"
          }
        >
          {message}
        </p>
      ) : null}
      <dl className="settings-current">
        <dt>Revisor</dt>
        <dd>
          {summary.screener ? (
            <>
              {summary.screener.providerKind === "OLLAMA_LOCAL"
                ? "Modelo local"
                : "Anthropic"}{" "}
              · <code>{summary.screener.model}</code>
            </>
          ) : (
            <>
              Desactivado.{" "}
              <Link
                href={`/admin/models?space=${encodeURIComponent(vault.space_id)}`}
              >
                Asignar un modelo
              </Link>
            </>
          )}
        </dd>
        <dt>Documentos</dt>
        <dd>
          {summary.screened} de {summary.documents} revisados
          {pending > 0 && summary.screener
            ? ` · ${pending} en cola`
            : ""} · {summary.flagged} marcado{summary.flagged === 1 ? "" : "s"}
        </dd>
      </dl>
      {summary.flaggedDocuments.length ? (
        <ul className="kb-flagged">
          {summary.flaggedDocuments.map((item) => (
            <li key={item.documentId}>
              <div className="kb-hit-head">
                <Link
                  className="kb-path"
                  href={`/knowledge/${encodeURIComponent(item.documentId)}`}
                >
                  {item.path}
                </Link>
                <span className="kb-trust is-flagged">Marcado</span>
              </div>
              <p className="kb-excerpt">
                {item.screening.reason ?? "Sin motivo registrado"}
                <span className="kb-channels">
                  {" · "}
                  {item.screening.decidedBy === "REVIEWER"
                    ? "decisión de un revisor"
                    : `revisor automático${item.screening.model ? ` (${item.screening.model})` : ""}`}
                  {item.screening.screenedAt
                    ? `, ${formatDate(item.screening.screenedAt)}`
                    : ""}
                </span>
              </p>
              <form action={overrideScreening} className="kb-override">
                <input type="hidden" name="vaultId" value={vault.id} />
                <input
                  type="hidden"
                  name="documentId"
                  value={item.documentId}
                />
                <input type="hidden" name="outcome" value="CLEAR" />
                <label>
                  Nota del revisor
                  <input
                    name="note"
                    required
                    maxLength={500}
                    placeholder="Por qué no es un intento de controlar agentes"
                  />
                </label>
                <button type="submit" className="settings-secondary">
                  No es un intento
                </button>
              </form>
            </li>
          ))}
        </ul>
      ) : (
        <p className="kb-empty">
          {summary.screener
            ? "Ningún documento marcado."
            : "Sin revisor de fuentes, no hay documentos marcados."}
        </p>
      )}
    </section>
  );
}
