"use client";
import { localized, t } from "../../lib/i18n";

import type { KnownReference } from "../../lib/known-references";
import { Help } from "../components/help";
import { Field } from "../components/field";
import { dateTimeLabel } from "../../lib/labels";
import Link from "next/link";
import {
  startTransition,
  useActionState,
  useEffect,
  useMemo,
  useState,
} from "react";
import { sendAuthorDocument } from "./actions";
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
  parseAuthorRecovery,
  serializeAuthorRecovery,
} from "./authoring-recovery";
import {
  TEMPLATE_PATH,
  templateDocument,
  composeDocument,
  documentParts,
  documentPath,
  KINDS,
  type DocumentParts,
  type Kind,
} from "./document-template";
import type { AuthorActionState, AuthorDraftState } from "./authoring-types";

type Vault = {
  id: string;
  space_id: string;
  vault_key: string;
  name: string;
};

const STEPS = localized(
  () =>
    [
      t("Escribir"),
      t("Enviarlo a revisión"),
      t("Una persona autorizada lo aprueba y se publica"),
    ] as const,
);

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
export function AuthoringForm({
  vaults,
  known = {},
}: {
  vaults: Vault[];
  /** What each base already has, to cite it. */
  known?: Readonly<Record<string, KnownReference[]>>;
}) {
  const [document, setDocument] = useState(0);
  return (
    <DocumentForm
      key={document}
      vaults={vaults}
      known={known}
      onAnother={() => setDocument((current) => current + 1)}
    />
  );
}

function DocumentForm({
  vaults,
  known,
  onAnother,
}: {
  vaults: Vault[];
  known: Readonly<Record<string, KnownReference[]>>;
  onAnother: () => void;
}) {
  const first = vaults[0]!;
  const [draft, setDraft] = useState<AuthorDraftState>(() =>
    initialDraft(first),
  );
  const [markdown, setMarkdown] = useState(false);
  const [recoveredAt, setRecoveredAt] = useState<string | null>(null);
  const [recoveryNotice, setRecoveryNotice] = useState(
    t(
      "Lo que escribes se guarda en este navegador. Todavía no se ha enviado nada.",
    ),
  );
  const [state, send, saving] = useActionState(
    sendAuthorDocument,
    INITIAL_ACTION_STATE,
  );
  const locked = state.phase === "SUBMITTED";

  useEffect(() => {
    const recovered = parseAuthorRecovery(
      window.localStorage.getItem(AUTHOR_RECOVERY_STORAGE_KEY),
    );
    if (!recovered) return;
    if (!vaults.some((vault) => vault.id === recovered.vaultId)) {
      window.localStorage.removeItem(AUTHOR_RECOVERY_STORAGE_KEY);
      setRecoveryNotice(
        t(
          "Se descartó un borrador de este navegador porque ya no tienes acceso a su base.",
        ),
      );
      return;
    }
    setDraft(recovered);
    setRecoveredAt(recovered.updatedAt);
    setRecoveryNotice(
      t(
        "Se recuperó el borrador de este navegador. Todavía no se ha guardado en la base.",
      ),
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
        t("Copia guardada en este navegador. Todavía no se ha enviado nada."),
      );
    }, 250);
    return () => window.clearTimeout(timeout);
  }, [draft, locked]);

  useEffect(() => {
    if (state.phase !== "SUBMITTED") return;
    window.localStorage.removeItem(AUTHOR_RECOVERY_STORAGE_KEY);
    // What was sent replaces the button that was pressed, at the end.
    document.getElementById("author-submitted")?.scrollIntoView();
  }, [state.phase]);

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
      t(
        "Copia de este navegador descartada. No se eliminó ningún borrador guardado ni revisión.",
      ),
    );
  }

  const step = locked ? 2 : 0;
  const parts = markdown ? null : documentParts(draft.content);
  const write = (change: Partial<DocumentParts>) => {
    if (!parts) return;
    const next = {
      ...parts,
      ...change,
      title: (change.title ?? parts.title).replace(/\s*\n\s*/gu, " "),
    };
    setDraft((current) => ({
      ...current,
      content: composeDocument(next),
      path: documentPath(next),
    }));
  };
  const pristine =
    !draft.summary.trim() &&
    !draft.reason.trim() &&
    draft.content === templateDocument();

  return (
    <>
      <ol className="draft-steps" aria-label={t("Pasos para publicar")}>
        {STEPS.map((name, index) => (
          <li key={name} aria-current={index === step ? "step" : undefined}>
            {index + 1}. {name}
          </li>
        ))}
      </ol>

      {locked && state.reviewId ? (
        <Section
          id="author-submitted"
          title={t("Enviado a revisión")}
          help={t("Ya no se puede cambiar desde aquí.")}
          action={<Authority kind="draft" label={t("Espera aprobación")} />}
        >
          <div>
            <p>{state.message}</p>
            <Link
              className="button-primary"
              href={"/reviews/" + state.reviewId}
            >
              {t("Abrir la revisión")}
            </Link>{" "}
            <button type="button" onClick={onAnother}>
              {t("Escribir otro")}
            </button>
            <TechDetails items={[[t("Revisión"), state.reviewId]]} />
          </div>
        </Section>
      ) : null}

      <form
        className="columns draft-form"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          startTransition(() => send(form));
        }}
      >
        <input type="hidden" name="spaceId" value={draft.spaceId} />
        <div className="draft-editor">
          <div
            className="draft-mode"
            role="group"
            aria-label={t("Cómo escribirlo")}
          >
            <button
              type="button"
              aria-pressed={Boolean(parts)}
              disabled={locked || (!parts && !documentParts(draft.content))}
              onClick={() => setMarkdown(false)}
            >
              {t("Formulario")}
            </button>
            <button
              type="button"
              aria-pressed={!parts}
              onClick={() => setMarkdown(true)}
            >
              Markdown
            </button>
            {!parts && !documentParts(draft.content) ? (
              <Help about={t("por qué no se puede volver al formulario")}>
                {t(
                  "Este texto tiene partes que el formulario no escribe. Sigue en Markdown para no perderlas.",
                )}
              </Help>
            ) : null}
          </div>
          {parts ? (
            <>
              <input type="hidden" name="content" value={draft.content} />
              <input type="hidden" name="path" value={draft.path} />
              <Field label={t("Título")}>
                <input
                  className="draft-title"
                  value={parts.title}
                  disabled={locked || saving}
                  required
                  maxLength={160}
                  placeholder={t("Cuándo avisa la guardia a Soporte")}
                  onChange={(event) => write({ title: event.target.value })}
                />
              </Field>
              <fieldset className="choice-line">
                <legend>{t("Qué es")}</legend>
                {(Object.keys(KINDS) as Kind[]).map((kind) => (
                  <label key={kind}>
                    <input
                      type="radio"
                      name="kind"
                      checked={parts.kind === kind}
                      disabled={locked || saving}
                      onChange={() => write({ kind })}
                    />
                    {KINDS[kind].label}
                  </label>
                ))}
              </fieldset>
              <Field
                label={t("Contenido")}
                help={t(
                  "Lo que otros leerán y citarán. Admite Markdown: ## para un apartado, - para una lista.",
                )}
              >
                <textarea
                  value={parts.body}
                  disabled={locked || saving}
                  required
                  rows={12}
                  placeholder={t(
                    "La guardia avisa a Soporte cuando la cola supera cuarenta mensajes.",
                  )}
                  onChange={(event) => write({ body: event.target.value })}
                />
              </Field>
              <Field
                label={t("En qué se apoya")}
                optional
                help={t(
                  "La fuente, la decisión o el hecho que lo respalda. Sin esto, quien revisa tendrá que averiguarlo.",
                )}
              >
                <textarea
                  value={parts.basis}
                  disabled={locked || saving}
                  rows={2}
                  onChange={(event) => write({ basis: event.target.value })}
                />
              </Field>
              {known[draft.vaultId]?.length && !locked ? (
                <Field label={t("Citar algo de la base")}>
                  <select
                    value=""
                    disabled={saving}
                    onChange={(event) => {
                      const item = known[draft.vaultId]?.find(
                        (each) => each.value === event.target.value,
                      );
                      if (!item) return;
                      const line = `- [${item.label.replace(/[[\]]/gu, "")}](${item.value})`;
                      write({
                        basis: parts.basis.trim()
                          ? `${parts.basis.trimEnd()}\n${line}`
                          : line,
                      });
                    }}
                  >
                    <option value="">
                      {t("Elige un documento o una fuente")}
                    </option>
                    {known[draft.vaultId]!.map((item) => (
                      <option key={item.value} value={item.value}>
                        {item.label} ({item.kind.toLowerCase()})
                      </option>
                    ))}
                  </select>
                </Field>
              ) : null}
            </>
          ) : (
            <Field
              label={t("Documento completo")}
              help={
                <>
                  {t("Empieza por una ficha entre guiones: ")}
                  <code>{t("id")}</code>
                  {t(" es un código único, ")}
                  <code>{t("type")}</code>
                  {t(" puede ser rule, decision, concept o workflow, y ")}
                  <code>{t("knowledge_layer")}</code>
                  {t(", el grupo.")}
                </>
              }
            >
              <textarea
                name="content"
                value={draft.content}
                disabled={locked || saving}
                required
                rows={24}
                onChange={(event) => update("content", event.target.value)}
              />
            </Field>
          )}
        </div>
        <div className="draft-side aside">
          <Field
            label={t("Qué cambia")}
            help={t(
              "Una frase, como «Los certificados se renuevan quince días antes de vencer». Es lo primero que lee quien revisa.",
            )}
          >
            <textarea
              name="summary"
              value={draft.summary}
              disabled={locked || saving}
              required
              minLength={3}
              maxLength={500}
              rows={2}
              onChange={(event) => update("summary", event.target.value)}
            />
          </Field>
          <Field
            label={t("Por qué hace falta")}
            help={t(
              "El problema, incidente o decisión que lo motiva, como «Un certificado vencido detuvo doce entregas».",
            )}
          >
            <textarea
              name="reason"
              value={draft.reason}
              disabled={locked || saving}
              required
              minLength={3}
              rows={2}
              onChange={(event) => update("reason", event.target.value)}
            />
          </Field>
          {parts ? null : (
            <Field
              label={t("Dónde se guarda")}
              help={t(
                "Carpeta y nombre del archivo dentro de la base, terminado en .md. Para corregir un documento que ya existe, usa su misma ruta.",
              )}
            >
              <input
                name="path"
                value={draft.path}
                disabled={locked || saving}
                required
                onChange={(event) => update("path", event.target.value)}
              />
            </Field>
          )}
          <Field label={t("Base de conocimiento")}>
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
          </Field>
          {!locked ? (
            <div>
              {state.phase === "ERROR" ? (
                <Notice tone="critical" title={t("No se envió")} role="alert">
                  <p>
                    {t("No se pudo enviar: ")}
                    {state.message}
                  </p>
                  <p>{t("Lo que has escrito sigue en este navegador.")}</p>
                </Notice>
              ) : null}

              <button
                type="submit"
                disabled={saving}
                className="button-primary"
              >
                {saving ? t("Enviando…") : t("Enviar a revisión")}
              </button>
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
              {t("Última copia:")}{" "}
              <time dateTime={recoveredAt}>{dateTimeLabel(recoveredAt)}</time>.
            </>
          ) : null}
        </p>
        {!locked && !pristine ? (
          <form action={discardRecovery}>
            <ConfirmSubmit
              label={t("Descartar lo que he escrito")}
              question={t(
                "¿Descartar el texto de este navegador? No se puede recuperar. Los borradores ya guardados no cambian.",
              )}
              confirmLabel={t("Sí, descartar")}
            />
          </form>
        ) : null}
      </div>
    </>
  );
}
