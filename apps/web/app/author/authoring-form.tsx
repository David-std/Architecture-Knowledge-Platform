"use client";

import { dateTimeLabel } from "../../lib/labels";
import Link from "next/link";
import { useActionState, useEffect, useMemo, useState } from "react";
import { saveAuthorDraft, submitAuthorReview } from "./actions";
import { InfoTooltip } from "../components/info-tooltip";
import {
  AUTHOR_RECOVERY_STORAGE_KEY,
  parseAuthorRecovery,
  serializeAuthorRecovery,
} from "./authoring-recovery";
import type { AuthorActionState, AuthorDraftState } from "./authoring-types";

type Vault = {
  id: string;
  space_id: string;
  vault_key: string;
  name: string;
};

const INITIAL_ACTION_STATE: AuthorActionState = { phase: "EDITING" };

function templateDocument(): string {
  return [
    "---",
    "id: RULE-CHANGE-ME",
    "type: rule",
    "title: Describe the governed knowledge change",
    "status: ACTIVE",
    "knowledge_layer: rules",
    "---",
    "",
    "# Describe the governed knowledge change",
    "",
    "Explain the rule, decision, constraint, or reusable knowledge here.",
    "",
    "## Evidence / rationale",
    "",
    "Reference the evidence that supports this proposal. The server will still",
    "validate the document and the reviewer remains responsible for publication.",
    "",
  ].join("\n");
}

function initialDraft(vault: Vault): AuthorDraftState {
  return {
    spaceId: vault.space_id,
    vaultId: vault.id,
    summary: "",
    path: "20-knowledge/rules/new-rule.md",
    reason: "",
    content: templateDocument(),
    updatedAt: "",
  };
}

export function AuthoringForm({ vaults }: { vaults: Vault[] }) {
  const first = vaults[0]!;
  const [draft, setDraft] = useState<AuthorDraftState>(() =>
    initialDraft(first),
  );
  const [recoveredAt, setRecoveredAt] = useState<string | null>(null);
  const [recoveryNotice, setRecoveryNotice] = useState(
    "Lo que escribes se guarda en este navegador. Todavía no se ha enviado nada.",
  );
  const [saveState, saveAction, saving] = useActionState(
    saveAuthorDraft,
    INITIAL_ACTION_STATE,
  );
  const [submitState, submitAction, submitting] = useActionState(
    submitAuthorReview,
    INITIAL_ACTION_STATE,
  );

  const locked =
    saveState.phase === "SAVED" || submitState.phase === "SUBMITTED";
  const activeReviewId =
    submitState.reviewId ??
    (saveState.phase === "SAVED" ? saveState.reviewId : undefined);

  useEffect(() => {
    const recovered = parseAuthorRecovery(
      window.localStorage.getItem(AUTHOR_RECOVERY_STORAGE_KEY),
    );
    if (!recovered) return;
    if (!vaults.some((vault) => vault.id === recovered.vaultId)) {
      window.localStorage.removeItem(AUTHOR_RECOVERY_STORAGE_KEY);
      setRecoveryNotice(
        "Se descartó un borrador de este navegador porque ya no tienes acceso a su base.",
      );
      return;
    }
    setDraft(recovered);
    setRecoveredAt(recovered.updatedAt);
    setRecoveryNotice(
      "Se recuperó el borrador de este navegador. Todavía no se ha guardado en AKP.",
    );
  }, [vaults]);

  useEffect(() => {
    if (locked) return;
    const timeout = window.setTimeout(() => {
      const serialized = serializeAuthorRecovery({
        spaceId: draft.spaceId,
        vaultId: draft.vaultId,
        summary: draft.summary,
        path: draft.path,
        reason: draft.reason,
        content: draft.content,
      });
      window.localStorage.setItem(AUTHOR_RECOVERY_STORAGE_KEY, serialized);
      const parsed = parseAuthorRecovery(serialized);
      setRecoveredAt(parsed?.updatedAt ?? null);
      setRecoveryNotice(
        "Copia guardada en este navegador. Todavía no se ha enviado nada.",
      );
    }, 250);
    return () => window.clearTimeout(timeout);
  }, [draft, locked]);

  useEffect(() => {
    if (saveState.phase !== "SAVED") return;
    window.localStorage.removeItem(AUTHOR_RECOVERY_STORAGE_KEY);
    setRecoveredAt(null);
    setRecoveryNotice(
      "El borrador ya está guardado en AKP; se borró la copia de este navegador.",
    );
  }, [saveState.phase]);

  const selectedVault = useMemo(
    () => vaults.find((vault) => vault.id === draft.vaultId) ?? first,
    [draft.vaultId, first, vaults],
  );

  function update<K extends keyof AuthorDraftState>(
    key: K,
    value: AuthorDraftState[K],
  ) {
    setDraft((current) => {
      if (key === "vaultId") {
        const nextVault = vaults.find((vault) => vault.id === value);
        if (nextVault) {
          return {
            ...current,
            vaultId: nextVault.id,
            spaceId: nextVault.space_id,
          };
        }
      }
      return { ...current, [key]: value };
    });
  }

  function discardRecovery() {
    window.localStorage.removeItem(AUTHOR_RECOVERY_STORAGE_KEY);
    setDraft(initialDraft(selectedVault));
    setRecoveredAt(null);
    setRecoveryNotice(
      "Copia de este navegador descartada. No se eliminó ningún borrador guardado ni revisión.",
    );
  }

  return (
    <div>
      <section className="card">
        <strong>Cómo se publica</strong>
        <ol>
          <li>
            <strong>Escribir:</strong> el texto se guarda solo en este
            navegador.
          </li>
          <li>
            <strong>Guardar borrador:</strong> AKP lo valida y lo guarda aparte
            del conocimiento publicado.
          </li>
          <li>
            <strong>Enviar a revisión:</strong> avisa a quien puede aprobarlo.
          </li>
          <li>
            <strong>Aprobar y publicar:</strong> lo decide una persona
            autorizada en Revisiones.
          </li>
        </ol>
      </section>

      <div
        className="card recovery-notice-card"
        role="status"
        aria-live="polite"
      >
        <div className="recovery-notice-info">
          <span className="recovery-status-pill">Copia local</span>
          <span className="recovery-notice-text">
            {recoveryNotice}
            {recoveredAt ? (
              <>
                {" "}
                Última copia:{" "}
                <time dateTime={recoveredAt}>{dateTimeLabel(recoveredAt)}</time>
                .
              </>
            ) : null}
          </span>
        </div>
        {!locked ? (
          <div className="recovery-notice-action">
            <button
              type="button"
              onClick={discardRecovery}
              className="action-button-secondary-compact"
            >
              Descartar la copia local
            </button>
          </div>
        ) : null}
      </div>

      <form
        action={saveAction}
        className="card authoring-form-card"
        style={{ marginTop: 16 }}
      >
        <input type="hidden" name="spaceId" value={draft.spaceId} />

        <div className="author-grid-2col">
          <label>
            <span className="form-label-title">
              Base de conocimiento
              <InfoTooltip text="Base donde se publicará este documento cuando se apruebe." />
            </span>
            <select
              name="vaultId"
              value={draft.vaultId}
              disabled={locked || saving}
              onChange={(event) => update("vaultId", event.target.value)}
            >
              {vaults.map((vault) => (
                <option key={vault.id} value={vault.id}>
                  {vault.name} ({vault.vault_key})
                </option>
              ))}
            </select>
          </label>

          <label>
            <span className="form-label-title">
              Ruta del documento
              <InfoTooltip text="Carpeta y nombre del archivo Markdown (.md) dentro de la base." />
            </span>
            <input
              name="path"
              value={draft.path}
              disabled={locked || saving}
              required
              onChange={(event) => update("path", event.target.value)}
              aria-describedby="author-path-help"
              placeholder="reglas/mi-regla.md"
            />
          </label>
        </div>
        <small id="author-path-help" className="muted form-field-example">
          Ejemplo: <code>reglas/convenciones-de-base-de-datos.md</code>
        </small>

        <div className="author-field-block">
          <label>
            <span className="form-label-title">
              Resumen del cambio
              <InfoTooltip text="Una frase: qué se añade, cambia o retira." />
            </span>
            <textarea
              name="summary"
              value={draft.summary}
              disabled={locked || saving}
              required
              minLength={3}
              maxLength={500}
              rows={3}
              className="form-textarea-summary"
              onChange={(event) => update("summary", event.target.value)}
              placeholder="Qué se añade, cambia o retira"
            />
          </label>
          <small className="muted form-field-example">
            Ejemplo: «Los certificados se renuevan quince días antes de vencer.»
          </small>
        </div>

        <div className="author-field-block">
          <label>
            <span className="form-label-title">
              Motivo
              <InfoTooltip text="Por qué hace falta este cambio." />
            </span>
            <textarea
              name="reason"
              value={draft.reason}
              disabled={locked || saving}
              required
              minLength={3}
              rows={2}
              className="form-textarea-reason"
              onChange={(event) => update("reason", event.target.value)}
              placeholder="El problema, incidente o decisión que lo motiva"
            />
          </label>
          <small className="muted form-field-example">
            Ejemplo: «Un certificado vencido detuvo doce entregas.»
          </small>
        </div>

        <div className="author-field-block">
          <label>
            <span className="form-label-title">
              Documento
              <InfoTooltip text="Texto completo en Markdown. El bloque entre --- identifica el documento: id, tipo, título, estado y capa." />
            </span>
            <textarea
              name="content"
              value={draft.content}
              disabled={locked || saving}
              required
              rows={20}
              className="markdown-editor-textarea"
              onChange={(event) => update("content", event.target.value)}
              aria-describedby="author-content-help"
            />
          </label>
          <small id="author-content-help" className="muted form-field-hint">
            Al guardar se comprueban los datos del documento, tu acceso y la
            ruta.
          </small>
        </div>

        {!locked ? (
          <div className="author-actions-bar">
            <button
              type="submit"
              disabled={saving}
              className="action-button-primary"
            >
              {saving ? "Guardando…" : "Guardar borrador"}
            </button>
          </div>
        ) : null}
      </form>

      {saveState.phase === "ERROR" ? (
        <div className="card" role="alert">
          No se pudo guardar: {saveState.message}
        </div>
      ) : null}

      {saveState.phase === "SAVED" && saveState.reviewId ? (
        <section className="card" style={{ marginTop: 16 }}>
          <h2>Borrador guardado</h2>
          <p>{saveState.message}</p>
          <p>
            Revisión <code>{saveState.reviewId}</code>
          </p>
          <p>
            Versión del borrador{" "}
            <code>{saveState.headCommit?.slice(0, 12) ?? "—"}</code>
          </p>
          <form action={submitAction}>
            <input type="hidden" name="reviewId" value={saveState.reviewId} />
            <button type="submit" disabled={submitting}>
              {submitting ? "Enviando…" : "Enviar a revisión"}
            </button>
          </form>
        </section>
      ) : null}

      {submitState.phase === "ERROR" ? (
        <div className="card" role="alert">
          No se pudo enviar: {submitState.message}
        </div>
      ) : null}

      {submitState.phase === "SUBMITTED" && activeReviewId ? (
        <section className="card" style={{ marginTop: 16 }}>
          <h2>Enviado a revisión</h2>
          <p>{submitState.message}</p>
          <Link
            href={"/reviews/" + activeReviewId}
            className="action-button-outline"
          >
            Abrir la revisión
          </Link>
        </section>
      ) : null}
    </div>
  );
}
