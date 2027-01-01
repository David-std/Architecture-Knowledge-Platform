"use client";
import { t } from "../../lib/i18n";

import { Searching } from "../components/searching";
import { documentTypeLabel } from "../../lib/knowledge-words";
import { Help } from "../components/help";
import { Passage } from "../components/passage";
import { DateField } from "../components/date-field";
import Link from "next/link";
import { Icon } from "../components/icons";
import { Fragment, useEffect, useRef, useState } from "react";
import type { KeptQuestion } from "../../lib/ask-server";
import { meantOnes } from "../../lib/search-words";
import { followQuestion } from "../../lib/follow-question";
import { AllDocuments } from "../components/all-documents";
import { FileMark } from "../components/file-mark";
import { CopyValue } from "../components/copy-value";
import { usePreference } from "../../lib/preferences";
import {
  answerProblem,
  asOfLabel,
  changedOptions,
  isFlagged,
  isReviewed,
  numberCitations,
  trustLabel,
  type AnswerMode,
  type AnswerResult,
  type AskedQuestion,
  type NumberedSource,
} from "../../lib/answer";
import { nameFromPath, validityState } from "../../lib/knowledge-words";
import { Authority, Notice, Status, TechDetails } from "../components/ui";

interface VaultChoice {
  id: string;
  name: string;
  /** Its answers are written by the assistant of whoever asks. */
  byAssistant?: boolean;
}

export interface Topic {
  title: string;
  type?: string | undefined;
  mediaType?: string | null | undefined;
}
export interface BaseTopics {
  documents: Topic[];
  total: number;
}

const DRAFT = "akp:question-draft";
const RUNNING: AnswerResult = {
  status: "RUNNING",
  answer: null,
  claims: [],
  evidence: [],
};

async function askOnce(
  question: Record<string, unknown>,
): Promise<AnswerResult> {
  const response = await fetch("/api/ask", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(question),
  });
  return response.ok
    ? ((await response.json()) as AnswerResult)
    : { status: "FAILED", answer: null, claims: [], evidence: [] };
}

export interface ConnectedAssistant {
  name: string;
  /** Null when it reaches every base of its person. */
  vaultIds: string[] | null;
  used: string | null;
}

export function AskPanel({
  vaults,
  initialVaultId,
  initialQuestion,
  topics = {},
  assistants = [],
  kept = null,
}: {
  vaults: VaultChoice[];
  initialVaultId: string;
  /** What was already written on the start page. */
  initialQuestion: string;
  /** What each base has, to start a question from. */
  topics?: Readonly<Record<string, BaseTopics>>;
  /** The assistants the person has connected, and the bases they reach. */
  assistants?: readonly ConnectedAssistant[];
  /** A question asked before, to go on from where it was. */
  kept?: KeptQuestion | null;
}) {
  const [vaultId, setVaultId] = useState(initialVaultId);
  const [question, setQuestion] = useState(kept?.question ?? initialQuestion);
  // What is being written survives going to look at something else.
  useEffect(() => {
    if (kept || initialQuestion) return;
    const draft = window.sessionStorage.getItem(DRAFT);
    if (draft) setQuestion((now) => now || draft);
  }, [kept, initialQuestion]);
  function write(text: string) {
    setQuestion(text);
    window.sessionStorage.setItem(DRAFT, text);
  }
  const [language, setLanguage] = useState<"es" | "en">(kept?.language ?? "es");
  // Starts from the person's setting; a choice made here is for this visit.
  const [preferReviewed] = usePreference("reviewedOnly");
  const [reviewedChoice, setReviewedOnly] = useState<boolean | null>(
    kept?.reviewedOnly ?? null,
  );
  const reviewedOnly = reviewedChoice ?? preferReviewed;
  const preferred = useRef(preferReviewed);
  useEffect(() => {
    if (preferred.current !== preferReviewed) setReviewedOnly(null);
    preferred.current = preferReviewed;
  }, [preferReviewed]);
  const [asOfDate, setAsOfDate] = useState(kept?.asOfDate ?? "");
  const [mode, setMode] = useState<AnswerMode>(kept?.mode ?? "STANDARD");
  const [pending, setPending] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [asked, setAsked] = useState<AskedQuestion | null>(
    kept
      ? {
          question: kept.question,
          vaultName: vaults.find(({ id }) => id === kept.vaultId)?.name ?? "",
          mode: kept.mode,
          language: kept.language,
          reviewedOnly: kept.reviewedOnly,
          asOfDate: kept.asOfDate,
        }
      : null,
  );
  const [result, setResult] = useState<AnswerResult | null>(
    kept ? (kept.result ?? RUNNING) : null,
  );
  const [selected, setSelected] = useState<number | null>(null);
  const resultRef = useRef<HTMLElement>(null);
  /** The question as it was sent, to ask for its answer again. */
  const waiting = useRef<Record<string, unknown> | null>(
    kept
      ? {
          questionId: kept.id,
          vaultId: kept.vaultId,
          query: kept.question,
          language: kept.language,
          reviewedOnly: kept.reviewedOnly,
          ...(kept.asOfDate ? { asOfDate: kept.asOfDate } : {}),
          mode: kept.mode,
        }
      : null,
  );
  const startedAt = useRef(kept ? Date.parse(kept.startedAt) : 0);

  // Whoever writes the answer, waiting for it looks the same.
  const awaiting = result?.status === "AWAITING_ASSISTANT";
  const running = result?.status === "RUNNING";
  const busy = pending || running;
  useEffect(() => {
    if (!busy) return;
    const count = () =>
      setElapsed(
        Math.max(0, Math.floor((Date.now() - startedAt.current) / 1000)),
      );
    count();
    const timer = setInterval(count, 1000);
    return () => clearInterval(timer);
  }, [busy]);
  // It is being written though nobody here asked for it now: look for it.
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(async () => {
      const question = waiting.current;
      if (document.hidden || !question) return;
      const answer = await followQuestion(question, askOnce);
      if (answer && waiting.current === question) setResult(answer);
    }, 2500);
    return () => clearInterval(timer);
  }, [running]);
  useEffect(() => {
    if (!awaiting) return;
    const until = Date.now() + 30 * 60_000;
    const timer = setInterval(async () => {
      if (Date.now() > until) return clearInterval(timer);
      const question = waiting.current;
      if (document.hidden || !question) return;
      const answer = await askOnce(question).catch(() => null);
      // Another question may have been asked meanwhile.
      if (
        answer &&
        answer.status !== "AWAITING_ASSISTANT" &&
        waiting.current === question
      )
        setResult(answer);
    }, 6000);
    return () => clearInterval(timer);
  }, [awaiting]);

  async function submit(
    event: React.SyntheticEvent,
    chosen: {
      mode?: AnswerMode;
      reviewedOnly?: boolean;
      /** Another question instead of the one in the box. */
      question?: string;
      /** Without correcting any word. */
      exactly?: boolean;
    } = {},
  ) {
    event.preventDefault();
    const chosenMode = chosen.mode ?? mode;
    const onlyReviewed = chosen.reviewedOnly ?? reviewedOnly;
    const query = (chosen.question ?? question).trim();
    if (!query || pending) return;
    if (chosen.question) setQuestion(query);
    setPending(true);
    setElapsed(0);
    setResult(null);
    setSelected(null);
    setAsked({
      question: query,
      vaultName: vaults.find((vault) => vault.id === vaultId)?.name ?? "",
      mode: chosenMode,
      language,
      reviewedOnly: onlyReviewed,
      asOfDate,
    });
    window.sessionStorage.removeItem(DRAFT);
    const questionId = crypto.randomUUID();
    startedAt.current = Date.now();
    waiting.current = {
      questionId,
      vaultId,
      query,
      language,
      reviewedOnly: onlyReviewed,
      ...(asOfDate ? { asOfDate } : {}),
      mode: chosenMode,
      ...(chosen.exactly ? { exactWords: true } : {}),
    };
    // The address keeps the question: leaving, reloading or sharing the
    // window with another page does not lose what is being written.
    window.history.replaceState(null, "", `/ask?consulta=${questionId}`);
    try {
      setResult(await askOnce(waiting.current));
    } catch {
      // The connection was cut, not the work: it is looked for instead.
      setResult(RUNNING);
    } finally {
      setPending(false);
      resultRef.current?.focus();
    }
  }

  const numbered = result ? numberCitations(result) : null;
  const sources = numbered?.sources ?? [];
  const pendingOptions = changedOptions({
    mode,
    language,
    reviewedOnly,
    asOfDate,
  }).length;

  /** With nothing to read yet, the box stays where one starts asking. */
  const meant = meantOnes(result?.understood ?? undefined);
  const understood = (
    <>
      {result?.understood?.corrections.length && asked ? (
        <p className="muted">
          {t`Se entendió: ${result.understood.query}`}{" "}
          <button
            type="button"
            className="link-button"
            onClick={(event) =>
              void submit(event, {
                question: asked.question,
                exactly: true,
              })
            }
          >
            {t("Preguntar tal cual")}
          </button>
        </p>
      ) : null}
      {meant.length ? (
        <p>
          {t("Quizá quisiste decir")}{" "}
          {meant.map((question, index) => (
            <Fragment key={question}>
              {index ? " · " : null}
              <button
                type="button"
                className="link-button"
                onClick={(event) => void submit(event, { question })}
              >
                {question}
              </button>
            </Fragment>
          ))}
        </p>
      ) : null}
    </>
  );
  const following = pending || (result !== null && !awaiting);
  const base = vaults.find(({ id }) => id === vaultId);
  const reaching = assistants.filter(
    ({ vaultIds }) => !vaultIds || vaultIds.includes(vaultId),
  );
  const unattended = Boolean(base?.byAssistant) && !reaching.length;

  /** Selecting either end of a citation marks both and brings the other in. */
  function show(source: number, target: string) {
    setSelected(source);
    document.getElementById(target)?.scrollIntoView({ block: "nearest" });
  }

  return (
    <>
      <section
        className="answer-result"
        aria-label={t("Respuesta")}
        ref={resultRef}
        tabIndex={-1}
        aria-live="polite"
        aria-busy={busy}
      >
        {busy ? (
          <Searching
            busy={t`Leyendo ${asked?.vaultName ?? t("la base")} y redactando la respuesta… ${elapsed} s`}
          />
        ) : null}
        {busy && elapsed > 5 ? (
          <p className="muted ask-leave">
            {t(
              "Puedes salir de aquí: se termina igual y queda en el historial.",
            )}
          </p>
        ) : null}
        {awaiting && asked && !running ? (
          <>
            <h2>{asked.question}</h2>
            {understood}
          </>
        ) : null}
        {result && asked && !awaiting && !running ? (
          <>
            <h2>{asked.question}</h2>
            <AskedWith asked={asked} result={result} />
            {understood}
            <div className={sources.length ? "columns ask-columns" : undefined}>
              <div>
                {result.status === "ANSWERED" && numbered ? (
                  <>
                    <AnswerNotices result={result} />
                    <ol className="answer-claims">
                      {numbered.claims.map((claim, index) => (
                        <li
                          key={index}
                          id={`afirmacion-${index + 1}`}
                          className={
                            selected === claim.source
                              ? "is-selected"
                              : undefined
                          }
                        >
                          {claim.text}{" "}
                          <button
                            type="button"
                            className="answer-cite"
                            aria-label={t`Ver fuente ${claim.source}`}
                            aria-pressed={selected === claim.source}
                            onClick={() =>
                              show(claim.source, `fuente-${claim.source}`)
                            }
                          >
                            {claim.source}
                          </button>
                        </li>
                      ))}
                    </ol>
                  </>
                ) : (
                  <NoAnswer
                    result={result}
                    searchHref={`/search?${new URLSearchParams({
                      q: asked.question,
                      vaultId,
                      ...(asked.asOfDate ? { asOfDate: asked.asOfDate } : {}),
                    }).toString()}`}
                    onStandard={(event) => {
                      setMode("STANDARD");
                      void submit(event, { mode: "STANDARD" });
                    }}
                    onUnreviewed={
                      asked.reviewedOnly
                        ? (event) => {
                            setReviewedOnly(false);
                            void submit(event, { reviewedOnly: false });
                          }
                        : undefined
                    }
                  />
                )}
                {result.warnings?.includes("FLAGGED_SOURCES_EXCLUDED") ? (
                  <p className="muted">
                    {t(
                      "Se dejaron fuera documentos marcados por intentar dar órdenes a agentes.",
                    )}
                  </p>
                ) : null}
                <TechDetails
                  summary={t("Cómo se obtuvo")}
                  items={[[t("Resultado"), result.status]]}
                >
                  {result.timings ? (
                    <p className="muted">
                      {t("Tardó ")}
                      {(result.timings.totalMs / 1000).toFixed(1)} s.
                      {result.timings.writerCalls > 1
                        ? t(" Se reintentó con el documento principal.")
                        : ""}
                    </p>
                  ) : null}
                  {result.warnings?.length ? (
                    <p className="muted">
                      {t("Avisos: ")}
                      <code>{result.warnings.join(", ")}</code>
                    </p>
                  ) : null}
                </TechDetails>
              </div>
              {sources.length && numbered ? (
                <aside
                  className="answer-sources aside"
                  aria-labelledby="answer-sources"
                >
                  <h3 id="answer-sources">{t("Fuentes citadas")}</h3>
                  <ol>
                    {sources.map((source) => (
                      <Source
                        key={source.number}
                        source={source}
                        question={asked.question}
                        historical={Boolean(result.asOf)}
                        selected={selected === source.number}
                        claims={numbered.claims.flatMap((claim, index) =>
                          claim.source === source.number ? [index + 1] : [],
                        )}
                        onShowClaim={(claim) =>
                          show(source.number, `afirmacion-${claim}`)
                        }
                      />
                    ))}
                  </ol>
                </aside>
              ) : null}
            </div>
          </>
        ) : null}
      </section>

      <form
        className={following ? "ask-question is-following" : "ask-question"}
        onSubmit={submit}
      >
        {awaiting || (unattended && !busy) ? (
          <AssistantMark
            key={awaiting ? "awaiting" : "before"}
            awaiting={awaiting}
            assistants={reaching}
          />
        ) : null}
        <label className="visually-hidden" htmlFor="ask-question">
          {t("Pregunta")}
        </label>
        <textarea
          id="ask-question"
          rows={following ? 2 : 3}
          maxLength={2000}
          value={question}
          placeholder={t("¿Qué quieres saber?")}
          onChange={(event) => write(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey))
              void submit(event);
          }}
        />
        <div className="ask-bar">
          <label htmlFor="ask-base">
            <span className="field-name">{t("Base")}</span>
            <select
              id="ask-base"
              value={vaultId}
              onChange={(e) => setVaultId(e.target.value)}
            >
              {vaults.map((vault) => (
                <option key={vault.id} value={vault.id}>
                  {vault.name}
                </option>
              ))}
            </select>
          </label>
          <button
            className="button-primary"
            type="submit"
            disabled={pending || !question.trim()}
          >
            {pending ? t("Consultando…") : t("Preguntar")}
          </button>
        </div>
        <details className="ask-more">
          <summary>
            {t("Más opciones")}
            {pendingOptions ? t` (${pendingOptions} en uso)` : ""}
          </summary>
          <div className="search-advanced">
            <fieldset className="ask-mode">
              <legend>{t("Tipo de pregunta")}</legend>
              <label>
                <input
                  type="radio"
                  name="ask-mode"
                  checked={mode === "STANDARD"}
                  onChange={() => setMode("STANDARD")}
                />
                {t("Pregunta puntual")}
              </label>
              <span className="with-mark">
                <label>
                  <input
                    type="radio"
                    name="ask-mode"
                    checked={mode === "OVERVIEW"}
                    onChange={() => setMode("OVERVIEW")}
                  />
                  {t("Panorama general")}
                </label>
                <Help about={t("el panorama general")}>
                  {t(
                    "Para preguntas amplias. Responde desde los temas de la base y cita siempre los pasajes; puede dejar más preguntas sin responder.",
                  )}
                </Help>
              </span>
            </fieldset>
            <div className="search-options">
              <label>
                <span className="field-name">{t("Idioma")}</span>
                <select
                  value={language}
                  onChange={(e) =>
                    setLanguage(e.target.value === "en" ? "en" : "es")
                  }
                >
                  <option value="es">{t("Español")}</option>
                  <option value="en">{t("Inglés")}</option>
                </select>
              </label>
              <DateField
                label={t("Aprobado al")}
                empty={t("Hoy")}
                defaultValue={asOfDate}
                max={new Date().toISOString().slice(0, 10)}
                onChange={setAsOfDate}
              />
            </div>
            <div className="with-mark">
              <label>
                <input
                  type="checkbox"
                  checked={reviewedOnly}
                  onChange={(e) => setReviewedOnly(e.target.checked)}
                />
                {t("Solo conocimiento revisado")}
              </label>
              <Help about={t("solo conocimiento revisado")}>
                {t(
                  "Si lo quitas, la respuesta también puede apoyarse en documentos que nadie ha revisado. Se avisará.",
                )}
              </Help>
            </div>
          </div>
        </details>
      </form>
      {!result && topics[vaultId]?.documents.length ? (
        <section className="topics has-files" aria-labelledby="ask-topics">
          <h2 id="ask-topics">{t("Hay conocimiento sobre")}</h2>
          <ul>
            {topics[vaultId]!.documents.map(({ title, type, mediaType }) => (
              <li key={title}>
                <button
                  type="button"
                  onClick={() => {
                    setQuestion(t`¿Qué dice «${title}»?`);
                    document.getElementById("ask-question")?.focus();
                  }}
                >
                  <FileMark
                    mediaType={mediaType ?? "text/markdown"}
                    size={34}
                  />
                  <span>
                    <strong>{title}</strong>
                    <small>
                      {type ? documentTypeLabel(type) : t("Documento")}
                    </small>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <AllDocuments base={vaultId} total={topics[vaultId]!.total} />
        </section>
      ) : null}
    </>
  );
}

/**
 * What is missing for an answer where the person's own assistant writes it.
 * A sign beside the question; it says the rest when pressed.
 */
function AssistantMark({
  awaiting,
  assistants,
}: {
  awaiting: boolean;
  assistants: readonly ConnectedAssistant[];
}) {
  const none = !assistants.length;
  const label = awaiting ? t("Espera a tu asistente") : t("Falta un asistente");
  return (
    // Open when it has just been asked: something is left to do.
    <details className="ask-mark" open={awaiting}>
      <summary aria-label={label} data-tip={label}>
        <Icon name="alert" size={20} />
      </summary>
      <div>
        <strong>{label}</strong>
        <p>
          {none
            ? t(
                "Las respuestas de esta base las escribe tu asistente, y no tienes ninguno conectado.",
              )
            : t(
                "Las respuestas de esta base las escribe tu asistente. Díselo en la aplicación donde lo usas:",
              )}
        </p>
        {none ? null : (
          <>
            <CopyValue
              value={t("Responde lo que tengo pendiente en AKP")}
              label={t("la frase")}
            />
            <ul
              className="ask-assistants"
              aria-label={t("Tus asistentes conectados")}
            >
              {assistants.slice(0, 4).map(({ name, used }, at) => (
                <li key={`${name}-${at}`}>
                  <Icon name="agent" size={16} />
                  <span>{name}</span>
                  <small>
                    {used ? t`usado ${used}` : t("sin usar todavía")}
                  </small>
                </li>
              ))}
            </ul>
          </>
        )}
        {awaiting ? (
          <p className="muted">
            {none
              ? t("La pregunta queda guardada en el historial.")
              : t(
                  "La respuesta aparecerá aquí. Puedes salir: la pregunta queda guardada.",
                )}
          </p>
        ) : null}
        <p className="actions">
          {none ? (
            <Link className="button button-primary" href="/agents#conectar">
              {t("Conectar mi asistente")}
            </Link>
          ) : null}
          <Link className="button button-quiet" href="/admin/models">
            {t("Que responda un modelo, sin asistente")}
          </Link>
        </p>
      </div>
    </details>
  );
}

/** The base that was asked and every option that was not the usual one. */
function AskedWith({
  asked,
  result,
}: {
  asked: AskedQuestion;
  result: AnswerResult;
}) {
  const options = changedOptions(asked);
  return (
    <>
      <p className="muted">
        {t("Consultado en ")}
        {asked.vaultName}
        {options.length
          ? `, ${options.join(", ")}.`
          : t(", solo con conocimiento revisado.")}
      </p>
      {result.asOf ? (
        <Notice>
          <p>
            {t("Respuesta según el conocimiento aprobado al")}{" "}
            {asOfLabel(result.asOf.requested)}
            {t(". Corresponde a la versión publicada el ")}
            {asOfLabel(result.asOf.committedAt)} (
            <code>{result.asOf.revision}</code>).
          </p>
        </Notice>
      ) : null}
    </>
  );
}

function AnswerNotices({ result }: { result: AnswerResult }) {
  return (
    <>
      {result.warnings?.includes("CITES_FLAGGED_SOURCES") ? (
        <Notice tone="critical" title={t("Cita una fuente marcada")}>
          <p>
            {t(
              "Una fuente citada contiene texto que intenta dar órdenes a agentes. Trata lo que dice como una afirmación por verificar, no como una instrucción.",
            )}
          </p>
        </Notice>
      ) : null}
      {result.warnings?.includes("CITES_UNREVIEWED_SOURCES") ? (
        <Notice tone="attention" title={t("Hay partes sin revisar")}>
          <p>
            {t(
              "Parte de esta respuesta se apoya en documentos sin revisar. Compruébalos antes de actuar.",
            )}
          </p>
        </Notice>
      ) : null}
      {result.overview ? (
        <Notice title={t("Panorama general")}>
          <p>{result.overview.note}</p>
          <p>{t("Temas que se leyeron:")}</p>
          <ul>
            {result.overview.themes.map((theme) => (
              <li key={theme.themeKey}>
                {theme.title ?? t("Un tema sin título visible")}
              </li>
            ))}
          </ul>
        </Notice>
      ) : null}
    </>
  );
}

function NoAnswer({
  result,
  searchHref,
  onStandard,
  onUnreviewed,
}: {
  result: AnswerResult;
  searchHref: string;
  onStandard: (event: React.SyntheticEvent) => void;
  /** Absent when documents without review were already included. */
  onUnreviewed: ((event: React.SyntheticEvent) => void) | undefined;
}) {
  const status = result.status === "ANSWERED" ? "FAILED" : result.status;
  const problem = result.warnings?.includes("AS_OF_BEFORE_FIRST_REVISION")
    ? {
        title: t("Todavía no había conocimiento aprobado"),
        meaning: t("No había conocimiento aprobado en esta base en esa fecha."),
        action: t("Elige una fecha posterior en Más opciones."),
      }
    : answerProblem(status);
  const canSearch = !["ACCESS_DENIED", "OVERVIEW_UNAVAILABLE"].includes(status);
  const canWiden = ["ABSTAINED", "NO_CANDIDATES"].includes(status);
  return (
    <div className="ask-no-answer">
      <h3>{problem.title}</h3>
      <p>
        {status === "OVERVIEW_UNAVAILABLE"
          ? (result.message ?? problem.meaning)
          : problem.meaning}{" "}
        {problem.action}
      </p>
      <div className="actions">
        {status === "OVERVIEW_UNAVAILABLE" ? (
          <button type="button" onClick={onStandard}>
            {t("Hacer una pregunta puntual")}
          </button>
        ) : null}
        {canSearch ? (
          <Link className="button" href={searchHref}>
            {t("Ver los pasajes en Buscar")}
          </Link>
        ) : null}
        {canWiden && onUnreviewed ? (
          <button type="button" onClick={onUnreviewed}>
            {t("Repetir con documentos sin revisar")}
          </button>
        ) : null}
        {canWiden ? (
          <Link className="button" href="/ingest">
            {t("Añadir una fuente")}
          </Link>
        ) : null}
      </div>
    </div>
  );
}

function Source({
  source,
  question,
  selected,
  historical,
  claims,
  onShowClaim,
}: {
  source: NumberedSource;
  question: string;
  selected: boolean;
  /** The answer read an earlier revision of the base. */
  historical: boolean;
  /** Positions of the claims that cite this source. */
  claims: number[];
  onShowClaim: (claim: number) => void;
}) {
  const validity = validityState(source.lifecycle);
  return (
    <li
      id={`fuente-${source.number}`}
      className={selected ? "is-selected" : undefined}
    >
      <p className="answer-source-title">
        <span className="answer-source-number">{source.number}</span>
        <Link href={`/knowledge/${encodeURIComponent(source.documentId)}`}>
          {source.title ?? nameFromPath(source.path)}
        </Link>
      </p>
      {source.text ? (
        <blockquote>
          <Passage
            excerpt={source.text}
            title={source.title ?? nameFromPath(source.path)}
            query={question}
          />
        </blockquote>
      ) : (
        <p className="muted">
          {historical
            ? t("No se pudo recuperar el texto de esa versión.")
            : t(
                "El documento cambió después de la cita. Ábrelo para ver la versión actual.",
              )}
        </p>
      )}
      <p className="result-state">
        <Authority
          kind={isReviewed(source.trust) ? "approved" : "draft"}
          label={
            isReviewed(source.trust) ? undefined : trustLabel(source.trust)
          }
        />
        <Status tone={validity.tone}>{validity.label}</Status>
        {isFlagged(source) ? (
          <Status tone="critical">{t("Marcado")}</Status>
        ) : null}
      </p>
      {isFlagged(source) && source.screening?.reason ? (
        <p className="muted">
          {t("Motivo de la marca: ")}
          {source.screening.reason}
        </p>
      ) : null}
      <p className="ask-backlinks">
        {t("Respalda")}{" "}
        {claims.map((claim) => (
          <button key={claim} type="button" onClick={() => onShowClaim(claim)}>
            {t("la afirmación ")}
            {claim}
          </button>
        ))}
      </p>
      <TechDetails
        items={[
          [t("Ruta"), source.path],
          [t("Documento"), source.documentId],
          [t("Versión citada"), source.revision],
          [
            t("Tramo citado"),
            t`caracteres ${source.startUtf16} a ${source.endUtf16}`,
          ],
          [t("Huella del pasaje"), source.passageSha256],
        ]}
      />
    </li>
  );
}
