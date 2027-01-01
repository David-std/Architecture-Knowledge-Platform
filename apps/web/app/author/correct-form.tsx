"use client";
import { startTransition, useActionState, useState } from "react";
import Link from "next/link";
import { t } from "../../lib/i18n";
import { Field } from "../components/field";
import { Notice } from "../components/ui";
import { sendCorrection } from "./correct-actions";
import { fileParts, isRetired, nameOf } from "./file-text";
import { correctionRefusal } from "./correct-words";

export interface CorrectedFile {
  path: string;
  content: string;
}

/** The text of what is corrected, and why; what is behind it is kept. */
export function CorrectForm({
  files,
  asked,
  back,
  returned,
  base,
}: {
  files: CorrectedFile[];
  /** What whoever reviewed it said. */
  asked?: string | null | undefined;
  back: string;
  /** The proposal that came back; without it, an approved document. */
  returned?: string | undefined;
  base?: { spaceId: string; vaultId: string } | undefined;
}) {
  const [state, send, sending] = useActionState(sendCorrection, {});
  const [bodies, setBodies] = useState(() =>
    files.map(({ content }) => fileParts(content).body),
  );
  const out = isRetired(files[0]?.content ?? "");
  const title = nameOf(files[0]?.content ?? "", files[0]?.path ?? "");
  return (
    <form
      className="work-form correct-form"
      // Sent by hand: a form that is sent by itself is emptied afterwards, and
      // a refusal would take away what was written.
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(
          event.currentTarget,
          (event.nativeEvent as SubmitEvent).submitter,
        );
        startTransition(() => send(form));
      }}
    >
      {returned ? (
        <input type="hidden" name="reviewId" value={returned} />
      ) : null}
      {base ? (
        <>
          <input type="hidden" name="spaceId" value={base.spaceId} />
          <input type="hidden" name="vaultId" value={base.vaultId} />
          <input
            type="hidden"
            name="correctSummary"
            value={t`Corregir «${title}»`}
          />
          <input
            type="hidden"
            name="retireSummary"
            value={t`Retirar «${title}»`}
          />
          <input
            type="hidden"
            name="restoreSummary"
            value={t`Recuperar «${title}»`}
          />
        </>
      ) : null}
      {asked ? (
        <blockquote className="correct-asked">
          <span className="muted">{t("Qué piden cambiar")}</span>
          {asked}
        </blockquote>
      ) : null}
      {files.map(({ path, content }, index) => (
        <div key={path}>
          <input type="hidden" name="path" value={path} />
          <input type="hidden" name="original" value={content} />
          <Field label={files.length > 1 ? nameOf(content, path) : t("Texto")}>
            <textarea
              name="body"
              value={bodies[index]}
              rows={files.length > 1 ? 14 : 22}
              required
              disabled={sending}
              onChange={(event) =>
                setBodies((now) =>
                  now.map((one, at) =>
                    at === index ? event.target.value : one,
                  ),
                )
              }
            />
          </Field>
        </div>
      ))}
      <Field label={t("Por qué")}>
        <input
          name="reason"
          required
          minLength={3}
          maxLength={2000}
          disabled={sending}
        />
      </Field>
      {state.code ? (
        <Notice
          tone="critical"
          role="alert"
          title={correctionRefusal(state.code)}
        >
          {state.issues?.length ? (
            <ul>
              {state.issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          ) : null}
        </Notice>
      ) : null}
      <div className="form-actions">
        <button type="submit" className="button-primary" disabled={sending}>
          {sending ? t("Enviando…") : t("Enviar a revisión")}
        </button>
        <Link className="button" href={back}>
          {t("Cancelar")}
        </Link>
        {base ? (
          <button
            type="submit"
            name="what"
            value={out ? "RESTORE" : "RETIRE"}
            className="button-quiet"
            disabled={sending}
          >
            {out ? t("Proponer recuperarlo") : t("Proponer retirarlo")}
          </button>
        ) : null}
      </div>
    </form>
  );
}
