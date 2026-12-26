import { NoAccess } from "../components/if-may";
import { IfMay } from "../components/if-may";
import Link from "next/link";
import { akp, akpOptional, akpVaults } from "../../lib/api";
import { placesOf, wasRun, type EvalRun } from "../../lib/evaluation";
import { localized, t } from "../../lib/i18n";
import { dateTimeLabel, relativeTime } from "../../lib/labels";
import { may, type SignedIn } from "../../lib/permissions";
import { BaseSwitcher } from "../admin/base-switcher";
import { ItemRow } from "../admin/item-row";
import { Scene } from "../components/artwork-cover";
import { ConfirmSubmit } from "../components/confirm-submit";
import { Field } from "../components/field";
import { Icon } from "../components/icons";
import { RawData } from "../components/raw-data";
import {
  Empty,
  Facts,
  Notice,
  PageHeader,
  Section,
  Status,
} from "../components/ui";
import { addQuestion, evaluateNow, removeQuestion } from "./actions";

interface Vault {
  id: string;
  space_id: string;
  name: string;
}

interface Question {
  id: string;
  query: string;
  documentId: string | null;
  documentTitle: string | null;
}

type Choice = { id: string; title: string };
const PAGE = 100;

/** The documents of a base, a page at a time, up to a thousand. */
async function documentsOf(vaultId: string): Promise<Choice[]> {
  const page = (offset: number) =>
    akpOptional<{ total: number; documents: Choice[] }>(
      `/v1/vaults/${encodeURIComponent(vaultId)}/documents?limit=${PAGE}&offset=${offset}`,
    );
  const first = await page(0);
  const more = Math.min(9, Math.ceil((first?.total ?? 0) / PAGE) - 1);
  const rest = await Promise.all(
    Array.from({ length: Math.max(0, more) }, (_, index) =>
      page((index + 1) * PAGE),
    ),
  );
  return [first, ...rest].flatMap((each) => each?.documents ?? []);
}

const RESULTS: Readonly<Record<string, string>> = localized(() => ({
  DONE: t("Evaluada. Junto a cada pregunta está el puesto en que salió."),
  ADDED: t("Pregunta añadida."),
  REMOVED: t("Pregunta quitada."),
  EVAL_QUESTIONS_REQUIRED: t("Añade al menos una pregunta para evaluar."),
}));

const percentage = (value: number | undefined) =>
  value === undefined ? "—" : `${Math.round(value * 100)} %`;

export default async function EvalsPage({
  searchParams,
}: {
  searchParams: Promise<{ vaultId?: string; resultado?: string }>;
}) {
  const [query, { runs }, { vaults }, me] = await Promise.all([
    searchParams,
    akp<{ runs: EvalRun[] }>("/v1/evals"),
    akpVaults<Vault>(),
    akp<SignedIn>("/v1/operator/me"),
  ]);
  const able = vaults.filter((vault) => may(me, "eval:run", vault.space_id));
  const selected =
    able.find((vault) => vault.id === query.vaultId) ?? able[0] ?? null;
  const [asked, list] = selected
    ? await Promise.all([
        akpOptional<{ questions: Question[] }>(
          `/v1/evals/questions?${new URLSearchParams({ spaceId: selected.space_id, vaultId: selected.id }).toString()}`,
        ),
        documentsOf(selected.id),
      ])
    : [null, []];
  const questions = asked?.questions ?? [];
  const documents = [...list].sort((left, right) =>
    left.title.localeCompare(right.title),
  );
  const done = runs
    .filter((run) => wasRun(run) && run.vault_id === selected?.id)
    .sort((left, right) => right.created_at.localeCompare(left.created_at));
  const [last] = done;
  const places = placesOf(last);
  const base = selected ? (
    <>
      <input type="hidden" name="spaceId" value={selected.space_id} />
      <input type="hidden" name="vaultId" value={selected.id} />
    </>
  ) : null;
  const good = ["DONE", "ADDED", "REMOVED"].includes(query.resultado ?? "");

  return (
    <main className="admin-page">
      <PageHeader
        title={t("Evaluaciones")}
        help={t(
          "Preguntas del equipo con el documento que debería salir. Repetirlas tras un cambio dice si la búsqueda mejora o empeora.",
        )}
        actions={
          selected ? (
            <BaseSwitcher bases={able} selected={selected} path="/evals" />
          ) : null
        }
      />
      {query.resultado ? (
        <Notice
          tone={good ? "ok" : "critical"}
          role={good ? "status" : "alert"}
        >
          <p>
            {RESULTS[query.resultado] ??
              t`No se pudo completar (${query.resultado}).`}
          </p>
        </Notice>
      ) : null}
      {selected ? (
        <>
          <section className="lead-card has-scene" aria-labelledby="eval-last">
            <div>
              <h2 id="eval-last">
                {last
                  ? t`Última, ${dateTimeLabel(last.created_at)}`
                  : t("¿Encuentra lo que tiene que encontrar?")}
              </h2>
              {last ? (
                <dl className="figures">
                  <div>
                    <dt>{t("Sale entre los 5 primeros")}</dt>
                    <dd>{percentage(last.metrics.meanRecallAt5)}</dd>
                  </div>
                  <div>
                    <dt>{t("Entre los 10 primeros")}</dt>
                    <dd>{percentage(last.metrics.meanRecallAt10)}</dd>
                  </div>
                  <div>
                    <dt>{t("Por pregunta")}</dt>
                    <dd>
                      {((last.metrics.meanLatencyMs ?? 0) / 1000).toFixed(1)} s
                    </dd>
                  </div>
                </dl>
              ) : (
                <p>
                  {t(
                    "Escribe preguntas de verdad y elige el documento que debería salir en cada una.",
                  )}
                </p>
              )}
              {questions.length ? (
                <form action={evaluateNow}>
                  {base}
                  <button type="submit" className="button-primary">
                    {questions.length === 1
                      ? t("Evaluar con la pregunta")
                      : t`Evaluar con las ${questions.length} preguntas`}
                  </button>
                </form>
              ) : null}
            </div>
            <Scene name="measure" />
          </section>

          <Section id="eval-questions" title={t("Preguntas")}>
            {documents.length ? (
              <form action={addQuestion} className="eval-add">
                {base}
                <Field label={t("Pregunta")}>
                  <input
                    name="query"
                    required
                    minLength={3}
                    maxLength={500}
                    placeholder={t("Como la haría alguien del equipo")}
                  />
                </Field>
                <Field label={t("Documento que debe salir")}>
                  <select name="documentId" required defaultValue="">
                    <option value="">{t("Elige un documento")}</option>
                    {documents.map(({ id, title }) => (
                      <option key={id} value={id}>
                        {title}
                      </option>
                    ))}
                  </select>
                </Field>
                <button type="submit">
                  <Icon name="add" />
                  {t("Añadir")}
                </button>
              </form>
            ) : (
              <Empty
                action={
                  <IfMay permission="source:write">
                    <Link className="button" href="/ingest">
                      {t("Añadir fuentes")}
                    </Link>
                  </IfMay>
                }
              >
                {t("Esta base todavía no tiene documentos aprobados.")}
              </Empty>
            )}
            {questions.length ? (
              <table className="data">
                <thead>
                  <tr>
                    <th>{t("Pregunta")}</th>
                    <th>{t("Debe salir")}</th>
                    <th>{t("La última vez")}</th>
                    <th>
                      <span className="visually-hidden">{t("Acciones")}</span>
                    </th>
                  </tr>
                </thead>
                {questions.map((question) => {
                  const place = places.get(question.id);
                  return (
                    <tbody key={question.id} className="item">
                      <tr>
                        <td className="item-name">
                          <strong>{question.query}</strong>
                        </td>
                        <td data-label={t("Debe salir")}>
                          {question.documentId ? (
                            <Link href={`/documents/${question.documentId}`}>
                              {question.documentTitle}
                            </Link>
                          ) : (
                            t("Ese documento ya no está")
                          )}
                        </td>
                        <td data-label={t("La última vez")}>
                          {place === undefined ? (
                            <Status tone="quiet">{t("Sin evaluar")}</Status>
                          ) : place === null ? (
                            <Status tone="critical">{t("No salió")}</Status>
                          ) : (
                            <Status tone={place <= 5 ? "ok" : "attention"}>
                              {t`En el puesto ${place}`}
                            </Status>
                          )}
                        </td>
                        <td className="item-end">
                          <div>
                            <form action={removeQuestion}>
                              {base}
                              <input
                                type="hidden"
                                name="questionId"
                                value={question.id}
                              />
                              <ConfirmSubmit
                                label={t("Quitar")}
                                question={t`¿Quitar «${question.query}»? Las evaluaciones hechas no cambian.`}
                                confirmLabel={t("Sí, quitar")}
                              />
                            </form>
                          </div>
                        </td>
                      </tr>
                    </tbody>
                  );
                })}
              </table>
            ) : null}
          </Section>

          {done.length ? (
            <Section id="eval-runs" title={t("Anteriores")}>
              <table className="data">
                <thead>
                  <tr>
                    <th>{t("Cuándo")}</th>
                    <th className="is-number">{t("Superadas")}</th>
                    <th className="is-number">{t("Entre los 5 primeros")}</th>
                    <th>
                      <span className="visually-hidden">{t("Acciones")}</span>
                    </th>
                  </tr>
                </thead>
                {done.map((run) => (
                  <ItemRow
                    key={run.id}
                    name={dateTimeLabel(run.created_at) ?? run.id}
                    toggle={t("Detalle")}
                    columns={4}
                    cells={
                      <>
                        <td className="item-name">
                          <strong>{dateTimeLabel(run.created_at)}</strong>
                          <small>{relativeTime(run.created_at)}</small>
                        </td>
                        <td data-label={t("Superadas")} className="is-number">
                          {t`${run.metrics.passed ?? 0} de ${run.metrics.cases}`}
                        </td>
                        <td data-label={t("Entre 5")} className="is-number">
                          {percentage(run.metrics.meanRecallAt5)}
                        </td>
                      </>
                    }
                  >
                    <Facts
                      items={[
                        [
                          t("Entre los 10 primeros"),
                          percentage(run.metrics.meanRecallAt10),
                        ],
                        [
                          t("Pone lo correcto arriba (MRR, de 0 a 1)"),
                          (run.metrics.meanReciprocalRank ?? 0).toFixed(3),
                        ],
                        [t("Versión de los documentos"), run.corpus_revision],
                        [t("Evaluación"), run.id],
                      ]}
                    />
                    <RawData
                      name={t("Registro completo")}
                      file="evaluacion.json"
                      value={JSON.stringify(run, null, 2)}
                    />
                  </ItemRow>
                ))}
              </table>
            </Section>
          ) : null}
        </>
      ) : (
        <NoAccess scene="measure">
          {t("Aquí entra quien puede lanzar evaluaciones.")}
        </NoAccess>
      )}
    </main>
  );
}
