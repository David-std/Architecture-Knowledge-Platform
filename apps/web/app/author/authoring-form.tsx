"use client";

import { dateTimeLabel } from "../../lib/labels";
import Link from "next/link";
import { useActionState, useEffect, useMemo, useState } from "react";
import { saveAuthorDraft, submitAuthorReview } from "./actions";
import { ConfirmSubmit } from "../components/confirm-submit";
import {
  Authority,
  Notice,
  Section,
  Status,
  TechDetails,
} from "../components/ui";
import {
  AUTHOR_RECOVERY_STORAGE_KEY,
  AUTHOR_SAVED_STORAGE_KEY,
  parseAuthorRecovery,
  parseSavedDraft,
  type SavedDraft,
  serializeAuthorRecovery,
} from "./authoring-recovery";
import {
  TEMPLATE_PATH,
  templateDocument,
  unfilledParts,
} from "./document-template";
import type { AuthorActionState, AuthorDraftState } from "./authoring-types";

type Vault = {
  id: string;
  space_id: string;
  vault_key: string;
  name: string;
};

const STEPS = [
  "Escribir",
  "Guardar el borrador",
  "Enviarlo a revisión",
  "Una persona autorizada lo aprueba y se publica",
] as const;

const INITIAL_ACTION_STATE: AuthorActionState = { phase: "EDITING" };

function initialDraft(vault: Vault): AuthorDraftState {
  return {
    spaceId: vault.space_id,
    vaultId: vault.id,
    summary: "",
    path: TEMPLATE_PATH,
    reason: "",
    content: templateDocument(),
    updatedAt: "",
  };
}

/** One document at a time; another one starts from a clean form. */
export function AuthoringForm({ vaults }: { vaults: Vault[] }) {
  const [document, setDocument] = useState(0);
  return (
    <DocumentForm
      key={document}
      vaults={vaults}
      onAnother={() => {
        window.sessionStorage.removeItem(AUTHOR_SAVED_STORAGE_KEY);
        setDocument((current) => current + 1);
      }}
    />
  );
}

function DocumentForm({
  vaults,
  onAnother,
}: {
  vaults: Vault[];
  onAnother: () => void;
}) {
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

  const [kept, setKept] = useState<SavedDraft | null>(null);
  const saved =
    saveState.phase === "SAVED" && saveState.reviewId
      ? { reviewId: saveState.reviewId, headCommit: saveState.headCommit }
      : kept;
  const locked = Boolean(saved) || submitState.phase === "SUBMITTED";
  const activeReviewId = submitState.reviewId ?? saved?.reviewId;

  useEffect(() => {
    const before = parseSavedDraft(
      window.sessionStorage.getItem(AUTHOR_SAVED_STORAGE_KEY),
    );
    if (before && vaults.some((vault) => vault.id === before.draft.vaultId)) {
      setKept(before);
      setDraft(before.draft);
      return;
    }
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
      "Se recuperó el borrador de este navegador. Todavía no se ha guardado en la base.",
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
    if (saveState.phase !== "SAVED" || !saveState.reviewId) return;
    window.sessionStorage.setItem(
      AUTHOR_SAVED_STORAGE_KEY,
      JSON.stringify({
        reviewId: saveState.reviewId,
        ...(saveState.headCommit ? { headCommit: saveState.headCommit } : {}),
        draft,
      } satisfies SavedDraft),
    );
    window.localStorage.removeItem(AUTHOR_RECOVERY_STORAGE_KEY);
    setRecoveredAt(null);
    setRecoveryNotice(
      "El borrador ya está guardado en la base; se borró la copia de este navegador.",
    );
    // The form is locked once saved, so the draft no longer changes.
  }, [saveState, draft]);

  useEffect(() => {
    if (submitState.phase === "SUBMITTED")
      window.sessionStorage.removeItem(AUTHOR_SAVED_STORAGE_KEY);
  }, [submitState.phase]);

  // The next step replaces the button that was pressed at the end of the form.
  useEffect(() => {
    if (saveState.phase === "SAVED")
      document.getElementById("author-saved")?.scrollIntoView();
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

  const submitted = submitState.phase === "SUBMITTED";
  const step = submitted ? 3 : locked ? 2 : 0;
  const unfilled = [
    ...unfilledParts(draft.content),
    ...(draft.path === TEMPLATE_PATH ? ["el nombre del archivo"] : []),
  ];
  const pristine =
    !draft.summary.trim() &&
    !draft.reason.trim() &&
    draft.content === templateDocument();

  return (
    <>
      <ol className="draft-steps" aria-label="Pasos para publicar">
        {STEPS.map((name, index) => (
          <li key={name} aria-current={index === step ? "step" : undefined}>
            {index + 1}. {name}
          </li>
        ))}
      </ol>

      {submitted && activeReviewId ? (
        <Section
          id="author-submitted"
          title="Enviado a revisión"
          description="Ya no se puede cambiar desde aquí."
          action={<Authority kind="draft" label="Espera aprobación" />}
        >
          <div className="section-body">
            <p>{submitState.message}</p>
            <Link
              className="button-primary"
              href={"/reviews/" + activeReviewId}
            >
              Abrir la revisión
            </Link>{" "}
            <button type="button" onClick={onAnother}>
              Escribir otro
            </button>
            <TechDetails items={[["Revisión", activeReviewId]]} />
          </div>
        </Section>
      ) : saved ? (
        <Section
          id="author-saved"
          title="Borrador guardado"
          description="Está guardado aparte del conocimiento publicado. Todavía no lo ha recibido nadie."
          action={<Authority kind="draft" label="Borrador sin enviar" />}
        >
          <div className="section-body">
            <p>
              Falta enviarlo a revisión: no se publica hasta que alguien
              autorizado lo apruebe.
            </p>
            <form action={submitAction} className="actions">
              <input type="hidden" name="reviewId" value={saved.reviewId} />
              <button
                type="submit"
                className="button-primary"
                disabled={submitting}
              >
                {submitting ? "Enviando…" : "Enviar a revisión"}
              </button>
              <button type="button" onClick={onAnother} disabled={submitting}>
                Dejarlo guardado y escribir otro
              </button>
            </form>
            {submitState.phase === "ERROR" ? (
              <Notice tone="critical" title="No se envió" role="alert">
                <p>No se pudo enviar: {submitState.message}</p>
                <p>El borrador sigue guardado. Puedes volver a intentarlo.</p>
              </Notice>
            ) : null}
            <TechDetails
              items={[
                ["Revisión", saved.reviewId],
                ["Versión del borrador", saved.headCommit],
              ]}
            />
          </div>
        </Section>
      ) : null}

      <form action={saveAction} className="draft-form">
        <input type="hidden" name="spaceId" value={draft.spaceId} />
        <div className="draft-editor">
          {!locked ? (
            <>
              {unfilled.length ? (
                <p className="draft-missing">
                  <Status tone="attention">Falta cambiar</Status>
                  <span className="muted">{unfilled.join(", ")}</span>
                </p>
              ) : null}
            </>
          ) : null}
          <label>
            Documento completo
            <textarea
              name="content"
              value={draft.content}
              disabled={locked || saving}
              required
              rows={24}
              onChange={(event) => update("content", event.target.value)}
              aria-describedby="author-content-help"
            />
            <small id="author-content-help">
              En Markdown. Al guardar se comprueban los datos del documento, tu
              acceso y la ruta.
            </small>
          </label>
          <aside className="draft-guide" aria-labelledby="author-guide">
            <h2 id="author-guide">
              Qué es el bloque entre guiones del principio
            </h2>
            <p>
              Son los datos con los que la base reconoce el documento. Cambia el
              código y el título; lo demás sirve tal cual para una regla.
            </p>
            <dl>
              <dt>
                <code>id</code>, cámbialo
              </dt>
              <dd>
                Un código que no use otro documento, como{" "}
                <code>RULE-PAGOS-001</code>.
              </dd>
              <dt>
                <code>title</code>, cámbialo
              </dt>
              <dd>El nombre con el que aparecerá en las búsquedas.</dd>
              <dt>
                <code>type</code>
              </dt>
              <dd>
                <code>rule</code> es una regla. También <code>decision</code>,{" "}
                <code>concept</code> o <code>workflow</code> (proceso).
              </dd>
              <dt>
                <code>status</code>
              </dt>
              <dd>
                <code>ACTIVE</code> es el estado que tendrá cuando se apruebe.
                No lo publica antes.
              </dd>
              <dt>
                <code>knowledge_layer</code>
              </dt>
              <dd>
                El grupo dentro de la base. <code>rules</code> es el de las
                reglas.
              </dd>
            </dl>
          </aside>
        </div>
        <div className="draft-side side-panel">
          <label>
            Qué cambia
            <textarea
              name="summary"
              value={draft.summary}
              disabled={locked || saving}
              required
              minLength={3}
              maxLength={500}
              rows={2}
              onChange={(event) => update("summary", event.target.value)}
              aria-describedby="author-summary-help"
            />
            <small id="author-summary-help">
              Una frase, como «Los certificados se renuevan quince días antes de
              vencer». Es lo primero que lee quien revisa.
            </small>
          </label>
          <label>
            Por qué hace falta
            <textarea
              name="reason"
              value={draft.reason}
              disabled={locked || saving}
              required
              minLength={3}
              rows={2}
              onChange={(event) => update("reason", event.target.value)}
              aria-describedby="author-reason-help"
            />
            <small id="author-reason-help">
              El problema, incidente o decisión que lo motiva, como «Un
              certificado vencido detuvo doce entregas».
            </small>
          </label>
          <label>
            Dónde se guarda
            <input
              name="path"
              value={draft.path}
              disabled={locked || saving}
              required
              onChange={(event) => update("path", event.target.value)}
              aria-describedby="author-path-help"
            />
            <small id="author-path-help">
              Carpeta y nombre del archivo dentro de la base, terminado en .md.
              Para corregir un documento que ya existe, usa su misma ruta.
            </small>
          </label>
          <label>
            Base de conocimiento
            <select
              name="vaultId"
              value={draft.vaultId}
              disabled={locked || saving}
              onChange={(event) => update("vaultId", event.target.value)}
            >
              {vaults.map((vault) => (
                <option key={vault.id} value={vault.id}>
                  {vault.name}
                </option>
              ))}
            </select>
          </label>
          {!locked ? (
            <div>
              {saveState.phase === "ERROR" ? (
                <Notice
                  tone="critical"
                  title="El borrador no se guardó"
                  role="alert"
                >
                  <p>No se pudo guardar: {saveState.message}</p>
                  <p>Lo que has escrito sigue en este navegador.</p>
                </Notice>
              ) : null}

              <button
                type="submit"
                disabled={saving}
                className="button-primary"
              >
                {saving ? "Guardando…" : "Guardar borrador"}
              </button>
              <p className="muted">
                Guardar no lo envía ni lo publica. Después podrás enviarlo a
                revisión.
              </p>
            </div>
          ) : null}
        </div>
      </form>

      <div className="draft-local">
        <p role="status" aria-live="polite">
          {recoveryNotice}
          {recoveredAt ? (
            <>
              {" "}
              Última copia:{" "}
              <time dateTime={recoveredAt}>{dateTimeLabel(recoveredAt)}</time>.
            </>
          ) : null}
        </p>
        {!locked && !pristine ? (
          <form action={discardRecovery}>
            <ConfirmSubmit
              label="Descartar lo que he escrito"
              question="¿Descartar el texto de este navegador? No se puede recuperar. Los borradores ya guardados no cambian."
              confirmLabel="Sí, descartar"
            />
          </form>
        ) : null}
      </div>
    </>
  );
}
