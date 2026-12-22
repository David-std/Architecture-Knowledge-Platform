"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import {
  Authority,
  Notice,
  Section,
  Status,
  TechDetails,
} from "../../components/ui";
import { isReviewed, trustLabel } from "../../../lib/answer";
import { retrievalChannels } from "../../../lib/knowledge-base";
import {
  dropped,
  movementLabel,
  movements,
  type TestHit,
  type TestRun,
} from "../../../lib/rag-settings";
import {
  resultMessage,
  type ModelRoleSetting,
  type RetrievalSettings,
} from "../../../lib/settings";

type Provider = "" | "OLLAMA_LOCAL" | "OPENAI_COMPATIBLE";

const EMPTY_READER = {
  model: "",
  modelDigest: "",
  localUrl: "http://127.0.0.1:11434",
  hostedUrl: "",
  credentialEnv: "",
};

/** The Reader model typed for the test, or undefined to keep the space's. */
function readerUnderTest(
  provider: Provider,
  reader: typeof EMPTY_READER,
): ModelRoleSetting | undefined {
  if (provider === "OLLAMA_LOCAL")
    return {
      providerKind: provider,
      model: reader.model.trim(),
      modelDigest: reader.modelDigest.trim().replace(/^sha256:/u, ""),
      baseUrl: reader.localUrl,
    };
  if (provider === "OPENAI_COMPATIBLE")
    return {
      providerKind: provider,
      model: reader.model.trim(),
      baseUrl: reader.hostedUrl.trim().replace(/\/+$/u, ""),
      credentialEnv: reader.credentialEnv.trim(),
    };
  return undefined;
}

async function runTest(body: Record<string, unknown>): Promise<TestRun> {
  const response = await fetch("/api/rag-test", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = (await response.json().catch(() => ({}))) as TestRun & {
    code?: string;
  };
  if (!response.ok) throw new Error(result.code ?? "REQUEST_FAILED");
  return result;
}

/**
 * Runs one question with the saved settings and then with the edited ones.
 * The runs are sequential so that one does not slow the other down.
 */
export function SettingsTestPanel({
  vaultId,
  edited,
  changed,
  invalid,
  readerDeployed,
  hostedAllowed,
}: {
  vaultId: string;
  edited: RetrievalSettings;
  changed: boolean;
  invalid: boolean;
  readerDeployed: boolean;
  hostedAllowed: boolean;
}) {
  const [question, setQuestion] = useState("");
  const [provider, setProvider] = useState<Provider>("");
  const [reader, setReader] = useState(EMPTY_READER);
  const [stage, setStage] = useState("");
  const [error, setError] = useState("");
  const [runs, setRuns] = useState<{
    question: string;
    saved: TestRun;
    edited: TestRun;
  } | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const evidenceReader = readerUnderTest(provider, reader);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const query = question.trim();
    if (!query || stage || invalid) return;
    setError("");
    setRuns(null);
    try {
      setStage("Buscando con la configuración guardada…");
      const savedRun = await runTest({ vaultId, query });
      setStage("Buscando con los valores editados…");
      const editedRun = await runTest({
        vaultId,
        query,
        settings: edited,
        ...(evidenceReader ? { evidenceReader } : {}),
      });
      setRuns({ question: query, saved: savedRun, edited: editedRun });
    } catch (failure) {
      setError(
        resultMessage(
          failure instanceof Error ? failure.message : "REQUEST_FAILED",
        ) ?? "",
      );
    } finally {
      setStage("");
      resultRef.current?.focus();
    }
  }

  const readerInput = (
    field: keyof typeof EMPTY_READER,
    label: string,
    placeholder: string,
  ) => (
    <div className="setting">
      <label htmlFor={`prueba-${field}`}>{label}</label>
      <input
        id={`prueba-${field}`}
        required
        value={reader[field]}
        placeholder={placeholder}
        onChange={(event) =>
          setReader((now) => ({ ...now, [field]: event.target.value }))
        }
      />
    </div>
  );

  return (
    <Section
      id="probar-cambios"
      title="Probar antes de guardar"
      description="Hace la misma pregunta con la configuración guardada y con los valores que has editado arriba. No guarda nada ni redacta una respuesta."
    >
      <form className="test-form" onSubmit={submit}>
        <div className="search-line">
          <label className="visually-hidden" htmlFor="prueba-pregunta">
            Pregunta
          </label>
          <input
            id="prueba-pregunta"
            required
            maxLength={2000}
            value={question}
            placeholder="Una pregunta que esta base debería responder"
            onChange={(event) => setQuestion(event.target.value)}
          />
          <button type="submit" disabled={!!stage || invalid}>
            Comparar
          </button>
        </div>
        {readerDeployed ? (
          <details>
            <summary>Probar también otro modelo Lector</summary>
            <div className="setting">
              <label htmlFor="prueba-lector">Modelo para la prueba</label>
              <select
                id="prueba-lector"
                value={provider}
                onChange={(event) =>
                  setProvider(event.target.value as Provider)
                }
              >
                <option value="">El que usa el espacio</option>
                <option value="OLLAMA_LOCAL">Modelo local (Ollama)</option>
                {hostedAllowed ? (
                  <option value="OPENAI_COMPATIBLE">
                    Servidor externo permitido
                  </option>
                ) : null}
              </select>
            </div>
            {provider
              ? readerInput("model", "Nombre del modelo", "qwen2.5:7b")
              : null}
            {provider === "OLLAMA_LOCAL" ? (
              <>
                {readerInput(
                  "modelDigest",
                  "Huella del modelo (digest)",
                  "64 caracteres",
                )}
                <div className="setting">
                  <label htmlFor="prueba-localUrl">Servidor local</label>
                  <select
                    id="prueba-localUrl"
                    value={reader.localUrl}
                    onChange={(event) =>
                      setReader((now) => ({
                        ...now,
                        localUrl: event.target.value,
                      }))
                    }
                  >
                    <option value="http://127.0.0.1:11434">
                      127.0.0.1:11434
                    </option>
                    <option value="http://127.0.0.1:11439">
                      127.0.0.1:11439
                    </option>
                  </select>
                </div>
              </>
            ) : null}
            {provider === "OPENAI_COMPATIBLE" ? (
              <>
                {readerInput(
                  "hostedUrl",
                  "Dirección del servidor",
                  "https://…",
                )}
                {readerInput(
                  "credentialEnv",
                  "Nombre de la variable con la clave",
                  "AKP_READER_API_KEY",
                )}
                <p className="muted">
                  Escribe solo el nombre de la variable del servidor, nunca la
                  clave.
                </p>
              </>
            ) : null}
          </details>
        ) : null}
        {!changed && !evidenceReader ? (
          <p className="muted">
            No has cambiado nada: las dos columnas deberían coincidir.
          </p>
        ) : null}
      </form>
      <div
        ref={resultRef}
        className="test-result"
        tabIndex={-1}
        aria-live="polite"
      >
        {stage ? <p>{stage}</p> : null}
        {error ? (
          <Notice tone="critical">
            <p>{error}</p>
          </Notice>
        ) : null}
        {runs ? <TestComparison {...runs} /> : null}
      </div>
    </Section>
  );
}

export function TestComparison({
  question,
  saved,
  edited,
}: {
  question: string;
  saved: TestRun;
  edited: TestRun;
}) {
  const lost = dropped(edited.hits, saved.hits);
  return (
    <>
      <h3>Resultados para «{question}»</h3>
      <div className="test-meaning">
        <p>De cada pasaje se dicen dos cosas distintas:</p>
        <dl>
          <dt>Si el documento está revisado</dt>
          <dd>
            «Aprobado» significa que una persona revisó el documento. No dice si
            responde a esta pregunta.
          </dd>
          <dt>Si se comprobó que responde</dt>
          <dd>
            «Confirmado» significa que se comprobó que el pasaje contiene la
            respuesta a esta pregunta. «Sin confirmar» no significa que sea
            falso ni que no responda: solo que no se pudo comprobar.
          </dd>
          <dt>Qué pasa con los pasajes sin confirmar</dt>
          <dd>
            En «Preguntar» también llegan al modelo que redacta, que solo
            responde si puede citarlos. Los agentes los reciben marcados como
            exploratorios, no como respuesta comprobada.
          </dd>
        </dl>
      </div>
      <div className="test-columns">
        <RunColumn title="Guardada" run={saved} />
        <RunColumn title="Editada" run={edited} previous={saved.hits} />
      </div>
      {lost.length ? (
        <>
          <h4>Ya no aparecen con los valores editados</h4>
          <ul>
            {lost.map((hit) => (
              <li key={hit.unitId ?? hit.documentId}>
                {hit.path ?? hit.title}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <p className="muted">
        La primera búsqueda puede tardar más si el servidor tiene que cargar los
        modelos. Repite la prueba antes de comparar tiempos.
      </p>
    </>
  );
}

const seconds = (ms: number) =>
  `${(ms / 1000).toLocaleString("es-ES", { maximumFractionDigits: 1 })} s`;

const READER_SOURCE = {
  TEST: "en prueba",
  SPACE: "elegido por el espacio",
  DEPLOYMENT: "del servidor",
} as const;

/** Who decided which passages count as confirmed, and what that implies. */
function decidedBy(reader: TestRun["report"]["models"]["evidenceReader"]): {
  who: string;
  implies: string;
} {
  if (!reader)
    return {
      who: "Una regla estricta, sin modelo Lector",
      implies:
        "Compara las palabras de la pregunta con las del pasaje y a menudo deja sin confirmar pasajes que sí responden.",
    };
  if (!reader.available)
    return {
      who: `Nadie: el Lector ${reader.model} no se pudo usar aquí`,
      implies:
        "Por eso no confirmó nada. No dice nada sobre si los pasajes responden.",
    };
  return {
    who: `El modelo Lector ${reader.model} (${READER_SOURCE[reader.source]})`,
    implies: `Leyó hasta ${reader.readPassages} pasajes y confirmó los que contienen la respuesta. Los que no leyó quedan sin confirmar.`,
  };
}

function RunColumn({
  title,
  run,
  previous,
}: {
  title: string;
  run: TestRun;
  previous?: readonly TestHit[];
}) {
  const moves = previous ? movements(run.hits, previous) : null;
  const admitted = run.hits.filter((hit) => hit.admitted).length;
  const reviewed = run.hits.filter((hit) => isReviewed(hit.trust)).length;
  const total = `${run.hits.length} ${run.hits.length === 1 ? "pasaje" : "pasajes"}`;
  const { models, latencyMs, answer } = run.report;
  const reader = models.evidenceReader;
  const decision = decidedBy(reader);
  return (
    <section aria-label={`Configuración ${title.toLowerCase()}`}>
      <h4>{title}</h4>
      <dl className="test-facts">
        <dt>Documentos aprobados</dt>
        <dd>
          {reviewed} de {total}
        </dd>
        <dt>Respuesta confirmada</dt>
        <dd>
          {admitted} de {total}
        </dd>
        <dt>Lo decidió</dt>
        <dd>
          {decision.who}. {decision.implies}
        </dd>
        <dt>Tiempo</dt>
        <dd>
          {seconds(latencyMs.total)} (confirmar pasajes:{" "}
          {seconds(latencyMs.admission)})
        </dd>
      </dl>
      {run.warnings.includes("SETTINGS_TEST_EMBEDDING_NOT_APPLIED") ? (
        <Notice tone="attention">
          <p>
            El modelo de embeddings nuevo no participa en esta prueba: antes hay
            que guardarlo y reindexar.
          </p>
        </Notice>
      ) : null}
      {run.hits.length ? (
        <ol className="results">
          {run.hits.map((hit, index) => {
            const move = moves?.[index];
            const channels = retrievalChannels(hit.reasons);
            return (
              <li
                className="result"
                key={hit.unitId ?? `${hit.documentId}:${index}`}
              >
                <h5>
                  {index + 1}.{" "}
                  <Link
                    href={`/knowledge/${encodeURIComponent(hit.documentId)}`}
                  >
                    {hit.title}
                  </Link>
                </h5>
                <p className="result-text">{hit.excerpt}</p>
                <p className="result-state">
                  {isReviewed(hit.trust) ? (
                    <Authority kind="approved" />
                  ) : (
                    <Authority kind="draft" label={trustLabel(hit.trust)} />
                  )}
                  <Status tone={hit.admitted ? "ok" : "attention"}>
                    {hit.admitted ? "Confirmado" : "Sin confirmar"}
                  </Status>
                  {move ? <strong>{movementLabel(move)}</strong> : null}
                </p>
                <TechDetails
                  items={[
                    ["Ruta", hit.path],
                    ["Documento", hit.documentId],
                    ["Pasaje", hit.unitId],
                    ["Encontrado por", channels.join(", ")],
                    ["Motivos", hit.reasons.join(", ")],
                  ]}
                />
              </li>
            );
          })}
        </ol>
      ) : (
        <p>Ningún pasaje coincide con la pregunta.</p>
      )}
      <TechDetails summary="Con qué se buscó">
        <dl className="test-facts">
          <dt>Embeddings</dt>
          <dd>{models.embedding?.model ?? "No se usaron"}</dd>
          <dt>Pregunta</dt>
          <dd>
            {models.queryTransformer
              ? "Con traducción o variantes"
              : "Solo la original"}
          </dd>
          <dt>Reordenador</dt>
          <dd>
            {models.reranker
              ? `${models.reranker.model}, hasta ${models.reranker.candidates} candidatos`
              : "No se usó"}
          </dd>
          <dt>Lector</dt>
          <dd>
            {!reader
              ? "No se usó"
              : reader.available
                ? `${reader.model} (${READER_SOURCE[reader.source]}), hasta ${reader.readPassages} pasajes`
                : `${reader.model}: no se pudo usar aquí`}
          </dd>
          <dt>Redactor</dt>
          <dd>
            Recibiría hasta {answer.contextPassages} pasajes; documentos
            ampliados: {answer.expandedDocuments}
          </dd>
        </dl>
      </TechDetails>
    </section>
  );
}
