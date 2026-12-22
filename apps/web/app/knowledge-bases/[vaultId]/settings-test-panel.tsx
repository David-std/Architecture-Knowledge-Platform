"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { trustLabel } from "../../../lib/answer";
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
    <div className="rag-field">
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
    <section className="settings-section" aria-labelledby="probar-cambios">
      <h2 id="probar-cambios">Probar antes de guardar</h2>
      <p className="settings-help">
        Hace la misma pregunta con la configuración guardada y con los valores
        que has editado arriba. No guarda nada ni redacta una respuesta.
      </p>
      <form className="settings-form" onSubmit={submit}>
        <div className="rag-field">
          <label htmlFor="prueba-pregunta">Pregunta</label>
          <input
            id="prueba-pregunta"
            required
            maxLength={2000}
            value={question}
            placeholder="Una pregunta que esta base debería responder"
            onChange={(event) => setQuestion(event.target.value)}
          />
        </div>
        {readerDeployed ? (
          <fieldset>
            <legend>Probar otro modelo Lector</legend>
            <div className="rag-field">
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
                <div className="rag-field">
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
                <p className="settings-help">
                  Escribe solo el nombre de la variable del servidor, nunca la
                  clave.
                </p>
              </>
            ) : null}
          </fieldset>
        ) : null}
        <div className="settings-actions">
          <button type="submit" disabled={!!stage || invalid}>
            Comparar
          </button>
        </div>
        {!changed && !evidenceReader ? (
          <p className="settings-help">
            No has cambiado nada: las dos columnas deberían coincidir.
          </p>
        ) : null}
      </form>
      <div
        ref={resultRef}
        className="rag-result"
        tabIndex={-1}
        aria-live="polite"
      >
        {stage ? <p>{stage}</p> : null}
        {error ? <p className="settings-result is-error">{error}</p> : null}
        {runs ? <TestComparison {...runs} /> : null}
      </div>
    </section>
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
      <div className="rag-compare">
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
      <p className="settings-help">
        «Confirmado» significa que AKP comprobó que el pasaje contiene la
        respuesta.{" "}
        {saved.report.models.evidenceReader ||
        edited.report.models.evidenceReader
          ? "Lo decide el modelo Lector leyendo cada pasaje."
          : "Sin un modelo Lector lo decide una regla estricta que compara las palabras de la pregunta, y a menudo deja sin confirmar pasajes que sí responden."}{" "}
        Los pasajes sin confirmar también llegan al Redactor, que solo responde
        si puede citarlos; los agentes los reciben marcados como exploratorios.
      </p>
      <p className="settings-help">
        La primera búsqueda puede tardar más si el servidor tiene que cargar los
        modelos; repite la prueba antes de comparar tiempos.
      </p>
    </>
  );
}

const seconds = (ms: number) =>
  `${(ms / 1000).toLocaleString("es-ES", { maximumFractionDigits: 1 })} s`;

const READER_SOURCE = {
  TEST: "en prueba",
  SPACE: "elegido por el espacio",
  DEPLOYMENT: "del despliegue",
} as const;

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
  const { models, latencyMs, answer } = run.report;
  const reader = models.evidenceReader;
  return (
    <section aria-label={`Configuración ${title.toLowerCase()}`}>
      <h4>{title}</h4>
      <dl className="settings-current">
        <dt>Tiempo</dt>
        <dd>
          {seconds(latencyMs.total)} (confirmar pasajes:{" "}
          {seconds(latencyMs.admission)})
        </dd>
        <dt>Confirmados</dt>
        <dd>
          {admitted} de {run.hits.length} pasajes
        </dd>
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
              : `${reader.model}: no se pudo usar aquí, así que no confirmó nada`}
        </dd>
        <dt>Redactor</dt>
        <dd>
          Recibiría hasta {answer.contextPassages} pasajes; documentos
          ampliados: {answer.expandedDocuments}
        </dd>
      </dl>
      {run.warnings.includes("SETTINGS_TEST_EMBEDDING_NOT_APPLIED") ? (
        <p className="rag-notice">
          El modelo de embeddings nuevo no participa en esta prueba: antes hay
          que guardarlo y reindexar.
        </p>
      ) : null}
      {run.hits.length ? (
        <ol className="kb-hits">
          {run.hits.map((hit, index) => {
            const move = moves?.[index];
            return (
              <li key={hit.unitId ?? `${hit.documentId}:${index}`}>
                <div className="kb-hit-head">
                  <span className="kb-rank">{index + 1}</span>
                  <Link
                    className="kb-path"
                    href={`/knowledge/${encodeURIComponent(hit.documentId)}`}
                  >
                    {hit.path ?? hit.title}
                  </Link>
                  <span>{hit.admitted ? "Confirmado" : "Sin confirmar"}</span>
                  {move ? <strong>{movementLabel(move)}</strong> : null}
                </div>
                <p className="kb-excerpt">{hit.excerpt}</p>
                <p className="kb-channels">
                  {[
                    trustLabel(hit.trust),
                    ...retrievalChannels(hit.reasons),
                  ].join(" · ")}
                </p>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="kb-empty">Ningún pasaje coincide con la pregunta.</p>
      )}
    </section>
  );
}
