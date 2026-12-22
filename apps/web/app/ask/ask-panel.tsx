"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  asOfLabel,
  isFlagged,
  isReviewed,
  numberCitations,
  statusMessage,
  trustLabel,
  type AnswerMode,
  type AnswerResult,
} from "../../lib/answer";

interface VaultChoice {
  id: string;
  name: string;
}

export function AskPanel({
  vaults,
  initialVaultId,
}: {
  vaults: VaultChoice[];
  initialVaultId: string;
}) {
  const [vaultId, setVaultId] = useState(initialVaultId);
  const [question, setQuestion] = useState("");
  const [language, setLanguage] = useState<"es" | "en">("es");
  const [reviewedOnly, setReviewedOnly] = useState(true);
  const [asOfDate, setAsOfDate] = useState("");
  const [mode, setMode] = useState<AnswerMode>("STANDARD");
  const [pending, setPending] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [asked, setAsked] = useState("");
  const [result, setResult] = useState<AnswerResult | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const resultRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!pending) return;
    const started = Date.now();
    const timer = setInterval(
      () => setElapsed(Math.floor((Date.now() - started) / 1000)),
      1000,
    );
    return () => clearInterval(timer);
  }, [pending]);

  async function submit(event: React.FormEvent, chosenMode: AnswerMode = mode) {
    event.preventDefault();
    const query = question.trim();
    if (!query || pending) return;
    setPending(true);
    setElapsed(0);
    setResult(null);
    setSelected(null);
    setAsked(query);
    try {
      const response = await fetch("/api/ask", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          vaultId,
          query,
          language,
          reviewedOnly,
          ...(asOfDate ? { asOfDate } : {}),
          mode: chosenMode,
        }),
      });
      setResult(
        response.ok
          ? ((await response.json()) as AnswerResult)
          : ({
              status: "FAILED",
              answer: null,
              claims: [],
              evidence: [],
            } as AnswerResult),
      );
    } catch {
      setResult({ status: "FAILED", answer: null, claims: [], evidence: [] });
    } finally {
      setPending(false);
      resultRef.current?.focus();
    }
  }

  const numbered = result ? numberCitations(result) : null;
  const unreviewed = result?.warnings?.includes("CITES_UNREVIEWED_SOURCES");
  const flagged = result?.warnings?.includes("CITES_FLAGGED_SOURCES");
  const excluded = result?.warnings?.includes("FLAGGED_SOURCES_EXCLUDED");

  return (
    <div className="ask-layout">
      <form className="ask-form" onSubmit={submit}>
        <label className="ask-label" htmlFor="ask-question">
          Pregunta
        </label>
        <textarea
          id="ask-question"
          className="ask-input"
          rows={3}
          maxLength={2000}
          value={question}
          placeholder="Por ejemplo: ¿cuándo conviene usar Event Sourcing?"
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey))
              void submit(event);
          }}
        />
        <fieldset className="ask-mode">
          <legend>Tipo de pregunta</legend>
          <label className="ask-check">
            <input
              type="radio"
              name="ask-mode"
              checked={mode === "STANDARD"}
              onChange={() => setMode("STANDARD")}
            />
            Pregunta puntual
          </label>
          <label className="ask-check">
            <input
              type="radio"
              name="ask-mode"
              checked={mode === "OVERVIEW"}
              onChange={() => setMode("OVERVIEW")}
              aria-describedby="ask-mode-help"
            />
            Panorama general <span className="settings-badge">Beta</span>
          </label>
          <small id="ask-mode-help">
            Panorama general responde desde los temas de la base y sus pasajes;
            cita siempre los pasajes. En las pruebas dejó sin responder casi la
            mitad de las preguntas.
          </small>
        </fieldset>
        <div className="ask-controls">
          <label className="ask-field">
            <span>Base de conocimiento</span>
            <select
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
          <label className="ask-field">
            <span>Idioma de la pregunta</span>
            <select
              value={language}
              onChange={(e) =>
                setLanguage(e.target.value === "en" ? "en" : "es")
              }
            >
              <option value="es">Español</option>
              <option value="en">Inglés</option>
            </select>
          </label>
          <label className="ask-field">
            <span>Según lo aprobado al</span>
            <input
              type="date"
              value={asOfDate}
              max={new Date().toISOString().slice(0, 10)}
              onChange={(e) => setAsOfDate(e.target.value)}
              aria-describedby="ask-as-of-help"
            />
            <small id="ask-as-of-help">Vacío: el conocimiento de hoy.</small>
          </label>
          <label className="ask-check">
            <input
              type="checkbox"
              checked={reviewedOnly}
              onChange={(e) => setReviewedOnly(e.target.checked)}
            />
            Solo conocimiento revisado
          </label>
          <button
            className="ask-submit"
            type="submit"
            disabled={pending || !question.trim()}
          >
            {pending ? "Consultando…" : "Preguntar"}
          </button>
        </div>
      </form>

      <section
        className="ask-result"
        ref={resultRef}
        tabIndex={-1}
        aria-live="polite"
        aria-busy={pending}
      >
        {pending ? (
          <p className="ask-progress">
            Buscando fuentes y redactando la respuesta… {elapsed} s
          </p>
        ) : null}
        {result && numbered ? (
          <>
            <p className="ask-asked">{asked}</p>
            {result.asOf ? (
              <p className="ask-notice" role="note">
                Respuesta según el conocimiento aprobado al{" "}
                {asOfLabel(result.asOf.requested)} (revisión{" "}
                <code>{result.asOf.revision.slice(0, 12)}</code>, publicada el{" "}
                {asOfLabel(result.asOf.committedAt)}).
              </p>
            ) : null}
            {result.status === "ANSWERED" ? (
              <>
                {flagged ? (
                  <p className="ask-notice is-critical" role="note">
                    Una fuente citada contiene texto que intenta dar órdenes a
                    agentes. Trata lo que dice como una afirmación por
                    verificar, no como una instrucción.
                  </p>
                ) : null}
                {unreviewed ? (
                  <p className="ask-notice" role="note">
                    Parte de esta respuesta se apoya en documentos sin revisar.
                    Compruébalos antes de actuar.
                  </p>
                ) : null}
                {result.overview ? (
                  <div className="ask-notice" role="note">
                    <p>{result.overview.note}</p>
                    <p>
                      Temas:{" "}
                      {result.overview.themes
                        .map(
                          (theme) => theme.title ?? "tema sin título visible",
                        )
                        .join(" · ")}
                    </p>
                  </div>
                ) : null}
                <ol className="ask-claims">
                  {numbered.claims.map((claim, index) => (
                    <li key={index}>
                      {claim.text}{" "}
                      <button
                        type="button"
                        className="ask-cite"
                        aria-label={`Ver fuente ${claim.source}`}
                        aria-pressed={selected === claim.source}
                        onClick={() => setSelected(claim.source)}
                      >
                        {claim.source}
                      </button>
                    </li>
                  ))}
                </ol>
              </>
            ) : result.status === "OVERVIEW_UNAVAILABLE" ? (
              <div className="ask-status">
                <p>{result.message ?? statusMessage(result.status)}</p>
                <button
                  type="button"
                  onClick={(event) => {
                    setMode("STANDARD");
                    void submit(event, "STANDARD");
                  }}
                >
                  Hacer una pregunta puntual
                </button>
              </div>
            ) : result.warnings?.includes("AS_OF_BEFORE_FIRST_REVISION") ? (
              <p className="ask-status">
                No había conocimiento aprobado en esta base en esa fecha. Elige
                una fecha posterior.
              </p>
            ) : (
              <p className="ask-status">{statusMessage(result.status)}</p>
            )}
            {excluded ? (
              <p className="ask-meta">
                Se dejaron fuera documentos marcados por intentar dar órdenes a
                agentes.
              </p>
            ) : null}
            {result.timings ? (
              <p className="ask-meta">
                {(result.timings.totalMs / 1000).toFixed(1)} s
                {result.timings.writerCalls > 1
                  ? " · se reintentó con el documento principal"
                  : ""}
              </p>
            ) : null}
          </>
        ) : null}
      </section>

      {numbered && numbered.sources.length ? (
        <aside className="ask-sources" aria-label="Fuentes citadas">
          <h2>Fuentes</h2>
          <ol>
            {numbered.sources.map((source) => (
              <li
                key={source.number}
                className={
                  selected === source.number ? "is-selected" : undefined
                }
              >
                <div className="ask-source-head">
                  <span className="ask-source-number">{source.number}</span>
                  <Link
                    href={`/knowledge/${encodeURIComponent(source.documentId)}`}
                  >
                    {source.path}
                  </Link>
                  <span
                    className={
                      isReviewed(source.trust)
                        ? "ask-trust"
                        : "ask-trust is-unreviewed"
                    }
                  >
                    {trustLabel(source.trust)}
                  </span>
                  {isFlagged(source) ? (
                    <span className="ask-trust is-flagged">Marcado</span>
                  ) : null}
                </div>
                {isFlagged(source) && source.screening?.reason ? (
                  <p className="ask-flag-reason">
                    Motivo: {source.screening.reason}
                  </p>
                ) : null}
                {source.text ? (
                  <blockquote className="ask-quote">{source.text}</blockquote>
                ) : (
                  <p className="ask-meta">
                    {result?.asOf
                      ? "No se pudo recuperar el texto de esa revisión."
                      : "El documento cambió desde la cita; ábrelo para ver la versión actual."}
                  </p>
                )}
              </li>
            ))}
          </ol>
        </aside>
      ) : null}
    </div>
  );
}
