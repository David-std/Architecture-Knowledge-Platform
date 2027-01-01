"use client";
import { startTransition, useActionState, useState } from "react";
import Link from "next/link";
import { HISTORY_ERRORS, type HistoryEntry } from "../../lib/history";
import { t } from "../../lib/i18n";
import { Field } from "../components/field";
import { Icon } from "../components/icons";
import { Notice } from "../components/ui";
import { writeEntry } from "./actions";

interface Row {
  key: number;
  /** Its place in the entry that is corrected. */
  kept: string;
  decision: string;
  why: string;
}

/** What a person did or decided, for the history of the project. */
export function EntryForm({
  vaultId,
  entry,
  back,
}: {
  vaultId: string;
  /** The one that is corrected. */
  entry?: HistoryEntry | undefined;
  back: string;
}) {
  const [state, send, sending] = useActionState(writeEntry, {});
  const [rows, setRows] = useState<Row[]>(
    (entry?.content.decisions ?? []).map(({ decision, why }, index) => ({
      key: index,
      kept: String(index),
      decision,
      why,
    })),
  );
  const area = (
    name: "asked" | "done" | "results" | "pending",
    label: string,
    required = false,
  ) => (
    <Field label={label} optional={!required}>
      <textarea
        name={name}
        defaultValue={entry?.content[name] ?? ""}
        required={required}
        rows={name === "done" ? 6 : 3}
        maxLength={20000}
      />
    </Field>
  );
  return (
    <main className="history-write">
      <header>
        <Link href={back}>
          <Icon name="back" size={16} />
          {t("Volver al historial")}
        </Link>
        <h1>
          {entry ? t("Corregir la entrada") : t("Anotar en el historial")}
        </h1>
      </header>
      <form
        className="work-form"
        // Sent by hand, so that a refusal does not empty what was written.
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          startTransition(() => send(form));
        }}
      >
        <input type="hidden" name="vaultId" value={vaultId} />
        {entry ? (
          <>
            <input type="hidden" name="id" value={entry.id} />
            <input
              type="hidden"
              name="content"
              value={JSON.stringify(entry.content)}
            />
          </>
        ) : null}
        <Field label={t("Título")}>
          <input
            name="title"
            required
            maxLength={200}
            defaultValue={entry?.title ?? ""}
          />
        </Field>
        {area("done", t("Qué se hizo"), true)}
        {area("asked", t("Qué se pidió"))}
        {area("results", t("Resultados"))}
        <section aria-labelledby="entry-decisions">
          <h2 id="entry-decisions">{t("Decisiones")}</h2>
          {rows.map((row) => (
            <div key={row.key} className="entry-decision">
              <input type="hidden" name="kept" value={row.kept} />
              <Field label={t("Qué se decidió")}>
                <input
                  name="decision"
                  defaultValue={row.decision}
                  required
                  maxLength={2000}
                />
              </Field>
              <Field label={t("Por qué")}>
                <input
                  name="why"
                  defaultValue={row.why}
                  required
                  maxLength={4000}
                />
              </Field>
              <button
                type="button"
                className="button-quiet"
                onClick={() =>
                  setRows((now) => now.filter(({ key }) => key !== row.key))
                }
              >
                {t("Quitar")}
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() =>
              setRows((now) => [
                ...now,
                {
                  key: Math.max(-1, ...now.map(({ key }) => key)) + 1,
                  kept: "",
                  decision: "",
                  why: "",
                },
              ])
            }
          >
            <Icon name="add" />
            {t("Añadir una decisión")}
          </button>
        </section>
        {area("pending", t("Queda pendiente"))}
        {entry ? null : (
          <Field label={t("Quién lo ve")}>
            <select name="visibility" defaultValue="TEAM">
              <option value="TEAM">{t("Mi equipo")}</option>
              <option value="ME">{t("Solo yo")}</option>
            </select>
          </Field>
        )}
        {state.code ? (
          <Notice
            tone="critical"
            role="alert"
            title={HISTORY_ERRORS[state.code] ?? t("No se pudo guardar")}
          />
        ) : null}
        <div className="form-actions">
          <button type="submit" className="button-primary" disabled={sending}>
            {sending ? t("Un momento…") : t("Guardar")}
          </button>
          <Link className="button" href={back}>
            {t("Cancelar")}
          </Link>
        </div>
      </form>
    </main>
  );
}
