"use client";
import { localized, t } from "../../../lib/i18n";

import { Passage } from "../../components/passage";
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
  localModelFrom,
  localModelValue,
  type LocalModel,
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
  installed,
}: {
  vaultId: string;
  edited: RetrievalSettings;
  changed: boolean;
  invalid: boolean;
  readerDeployed: boolean;
  hostedAllowed: boolean;
  installed: readonly LocalModel[];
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
      setStage(t("Buscando con la configuración guardada…"));
      const savedRun = await runTest({ vaultId, query });
      setStage(t("Buscando con los valores editados…"));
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
      title={t("Probar antes de guardar")}
      help={t(
        "Hace la misma pregunta con la configuración guardada y con los valores que has editado arriba. No guarda nada ni redacta una respuesta.",
      )}
    >
      <form className="test-form" onSubmit={submit}>
        <div className="search-line">
          <label className="visually-hidden" htmlFor="prueba-pregunta">
            {t("Pregunta")}
          </label>
          <input
            id="prueba-pregunta"
            required
            maxLength={2000}
            value={question}
            placeholder={t("Una pregunta que esta base debería responder")}
            onChange={(event) => setQuestion(event.target.value)}
          />
          <button type="submit" disabled={!!stage || invalid}>
            {t("Comparar")}
          </button>
        </div>
        {readerDeployed ? (
          <details>
            <summary>{t("Probar también otro modelo Lector")}</summary>
            <div className="setting">
              <label htmlFor="prueba-lector">
                {t("Modelo para la prueba")}
              </label>
              <select
                id="prueba-lector"
                value={
                  provider === "OLLAMA_LOCAL"
                    ? localModelValue({
                        model: reader.model,
                        modelDigest: reader.modelDigest,
                        baseUrl: reader.localUrl,
                      })
                    : provider
                }
                onChange={(event) => {
                  const { value } = event.target;
                  if (!value || value === "OPENAI_COMPATIBLE") {
                    setProvider(value ? "OPENAI_COMPATIBLE" : "");
                    setReader(EMPTY_READER);
                    return;
                  }
                  const { baseUrl, ...model } = localModelFrom(value);
                  setProvider("OLLAMA_LOCAL");
                  setReader({ ...EMPTY_READER, ...model, localUrl: baseUrl });
                }}
              >
                <option value="">{t("El que usa el espacio")}</option>
                {installed.map((each) => (
                  <option
                    key={localModelValue(each)}
                    value={localModelValue(each)}
                  >
                    {each.model}
                    {t(" (en este servidor)")}
                  </option>
                ))}
                {hostedAllowed ? (
                  <option value="OPENAI_COMPATIBLE">
                    {t("Un servidor externo permitido")}
                  </option>
                ) : null}
              </select>
            </div>
            {provider === "OPENAI_COMPATIBLE"
              ? readerInput("model", t("Modelo"), t("Nombre en ese servidor"))
              : null}
            {provider === "OPENAI_COMPATIBLE" ? (
              <>
                {readerInput(
                  "hostedUrl",
                  t("Dirección del servidor"),
                  t("https://…"),
                )}
                {readerInput(
                  "credentialEnv",
                  t("Nombre de la variable con la clave"),
                  "AKP_READER_API_KEY",
                )}
              </>
            ) : null}
          </details>
        ) : null}
        {!changed && !evidenceReader ? (
          <p className="muted">
            {t("No has cambiado nada: las dos columnas deberían coincidir.")}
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
      <h3>{t`Resultados para «${question}»`}</h3>
      <div className="test-meaning">
        <p>{t("De cada pasaje se dicen dos cosas distintas:")}</p>
        <dl>
          <dt>{t("Si el documento está revisado")}</dt>
          <dd>
            {t(
              "«Aprobado» significa que una persona revisó el documento. No dice si responde a esta pregunta.",
            )}
          </dd>
          <dt>{t("Si se comprobó que responde")}</dt>
          <dd>
            {t(
              "«Confirmado» significa que se comprobó que el pasaje contiene la respuesta a esta pregunta. «Sin confirmar» no significa que sea falso ni que no responda: solo que no se pudo comprobar.",
            )}
          </dd>
          <dt>{t("Qué pasa con los pasajes sin confirmar")}</dt>
          <dd>
            {t(
              "En «Preguntar» también llegan al modelo que redacta, que solo responde si puede citarlos. Los agentes los reciben marcados como exploratorios, no como respuesta comprobada.",
            )}
          </dd>
        </dl>
      </div>
      <div className="test-columns">
        <RunColumn title={t("Guardada")} run={saved} />
        <RunColumn title={t("Editada")} run={edited} previous={saved.hits} />
      </div>
      {lost.length ? (
        <>
          <h4>{t("Ya no aparecen con los valores editados")}</h4>
          <ul>
            {lost.map((hit) => (
              <li key={hit.unitId ?? hit.documentId}>
                {hit.path ?? hit.title}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </>
  );
}

const seconds = (ms: number) =>
  `${(ms / 1000).toLocaleString("es-ES", { maximumFractionDigits: 1 })} s`;

const READER_SOURCE = localized(
  () =>
    ({
      TEST: t("en prueba"),
      SPACE: t("elegido por el espacio"),
      DEPLOYMENT: t("del servidor"),
    }) as const,
);

/** Who decided which passages count as confirmed, and what that implies. */
function decidedBy(reader: TestRun["report"]["models"]["evidenceReader"]): {
  who: string;
  implies: string;
} {
  if (!reader)
    return {
      who: t("Una regla estricta, sin modelo Lector"),
      implies: t(
        "Compara las palabras de la pregunta con las del pasaje y a menudo deja sin confirmar pasajes que sí responden.",
      ),
    };
  if (!reader.available)
    return {
      who: t`Nadie: el Lector ${reader.model} no se pudo usar aquí`,
      implies: t(
        "Por eso no confirmó nada. No dice nada sobre si los pasajes responden.",
      ),
    };
  return {
    who: t`El modelo Lector ${reader.model} (${READER_SOURCE[reader.source]})`,
    implies: t`Leyó hasta ${reader.readPassages} pasajes y confirmó los que contienen la respuesta. Los que no leyó quedan sin confirmar.`,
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
  const total = `${run.hits.length} ${run.hits.length === 1 ? t("pasaje") : t("pasajes")}`;
  const { models, latencyMs, answer } = run.report;
  const reader = models.evidenceReader;
  const decision = decidedBy(reader);
  return (
    <section aria-label={t`Configuración ${title.toLowerCase()}`}>
      <h4>{title}</h4>
      <dl className="test-facts">
        <dt>{t("Documentos aprobados")}</dt>
        <dd>
          {reviewed}
          {t(" de ")}
          {total}
        </dd>
        <dt>{t("Respuesta confirmada")}</dt>
        <dd>
          {admitted}
          {t(" de ")}
          {total}
        </dd>
        <dt>{t("Lo decidió")}</dt>
        <dd>
          {decision.who}. {decision.implies}
        </dd>
        <dt>{t("Tiempo")}</dt>
        <dd>
          {seconds(latencyMs.total)}
          {t(" (confirmar pasajes:")} {seconds(latencyMs.admission)})
        </dd>
      </dl>
      {run.warnings.includes("SETTINGS_TEST_EMBEDDING_NOT_APPLIED") ? (
        <Notice tone="attention">
          <p>
            {t(
              "El modelo de embeddings nuevo no participa en esta prueba: antes hay que guardarlo y reindexar.",
            )}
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
                <Passage excerpt={hit.excerpt} title={hit.title} query="" />
                <p className="result-state">
                  {isReviewed(hit.trust) ? (
                    <Authority kind="approved" />
                  ) : (
                    <Authority kind="draft" label={trustLabel(hit.trust)} />
                  )}
                  <Status tone={hit.admitted ? "ok" : "attention"}>
                    {hit.admitted ? t("Confirmado") : t("Sin confirmar")}
                  </Status>
                  {move ? <strong>{movementLabel(move)}</strong> : null}
                </p>
                <TechDetails
                  items={[
                    [t("Ruta"), hit.path],
                    [t("Documento"), hit.documentId],
                    [t("Pasaje"), hit.unitId],
                    [t("Encontrado por"), channels.join(", ")],
                    [t("Motivos"), hit.reasons.join(", ")],
                  ]}
                />
              </li>
            );
          })}
        </ol>
      ) : (
        <p>{t("Ningún pasaje coincide con la pregunta.")}</p>
      )}
      <TechDetails summary={t("Con qué se buscó")}>
        <dl className="test-facts">
          <dt>{t("Embeddings")}</dt>
          <dd>{models.embedding?.model ?? t("No se usaron")}</dd>
          <dt>{t("Pregunta")}</dt>
          <dd>
            {models.queryTransformer
              ? t("Con traducción o variantes")
              : t("Solo la original")}
          </dd>
          <dt>{t("Reordenador")}</dt>
          <dd>
            {models.reranker
              ? t`${models.reranker.model}, hasta ${models.reranker.candidates} candidatos`
              : t("No se usó")}
          </dd>
          <dt>{t("Lector")}</dt>
          <dd>
            {!reader
              ? t("No se usó")
              : reader.available
                ? t`${reader.model} (${READER_SOURCE[reader.source]}), hasta ${reader.readPassages} pasajes`
                : t`${reader.model}: no se pudo usar aquí`}
          </dd>
          <dt>{t("Redactor")}</dt>
          <dd>
            {t("Recibiría hasta ")}
            {answer.contextPassages}
            {t(" pasajes; documentos ampliados: ")}
            {answer.expandedDocuments}
          </dd>
        </dl>
      </TechDetails>
    </section>
  );
}
