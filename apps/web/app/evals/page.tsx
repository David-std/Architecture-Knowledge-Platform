import { localized, t } from "../../lib/i18n";
import { RawData } from "../components/raw-data";
import Link from "next/link";
import { akp } from "../../lib/api";
import { dateTimeLabel, relativeTime } from "../../lib/labels";
import {
  Empty,
  PageHeader,
  Section,
  Status,
  TechDetails,
  type Tone,
} from "../components/ui";
import { Facts } from "../components/ui";
import { ItemRow } from "../admin/item-row";

interface EvalRun {
  id: string;
  vault_id: string;
  eval_pack: string;
  corpus_revision: string;
  status: string;
  created_at: string;
  metrics: {
    cases?: number;
    passed?: number;
    criticalFailures?: number;
    meanRecallAt5?: number;
    meanRecallAt10?: number;
    meanReciprocalRank?: number;
    meanNdcgAt10?: number;
    meanEvidenceRecall?: number;
    meanCitationPrecision?: number;
    unsupportedAnswerRate?: number;
    noAnswerAccuracy?: number;
    meanLatencyMs?: number;
    meanEstimatedTokens?: number;
    exactIdentifierRecall?: number;
    crossLanguageRecall?: number;
    results?: unknown[];
    [key: string]: unknown;
  };
}

const STATUS: Readonly<Record<string, [string, Tone]>> = localized(() => ({
  REQUESTED: [t("Pedida, sin resultados"), "quiet"],
  RUNNING: [t("En curso"), "quiet"],
  PASSED: [t("Sin fallos críticos"), "ok"],
  FAILED: [t("Con fallos críticos"), "critical"],
}));

const measured = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const percentage = (value: unknown) =>
  measured(value) ? `${(value * 100).toFixed(1)} %` : null;
const decimal = (value: unknown, digits: number, unit = "") =>
  measured(value) ? `${value.toFixed(digits)}${unit}` : null;

/** Each measure with what it says about answers, not only its usual name. */
function measures(metrics: EvalRun["metrics"]) {
  return [
    [
      t("Encuentra el documento correcto entre los 10 primeros"),
      percentage(metrics.meanRecallAt10),
    ],
    [
      t("Encuentra el documento correcto entre los 5 primeros"),
      percentage(metrics.meanRecallAt5),
    ],
    [
      t("Pone lo correcto arriba (MRR, de 0 a 1)"),
      decimal(metrics.meanReciprocalRank, 3),
    ],
    [
      t("Ordena bien los 10 primeros (nDCG, de 0 a 1)"),
      decimal(metrics.meanNdcgAt10, 3),
    ],
    [
      t("Encuentra la evidencia esperada"),
      percentage(metrics.meanEvidenceRecall),
    ],
    [t("Citas correctas"), percentage(metrics.meanCitationPrecision)],
    [
      t("Respuestas sin respaldo (menos es mejor)"),
      percentage(metrics.unsupportedAnswerRate),
    ],
    [
      t("Se abstiene cuando no hay respuesta"),
      percentage(metrics.noAnswerAccuracy),
    ],
    [
      t("Encuentra identificadores exactos"),
      percentage(metrics.exactIdentifierRecall),
    ],
    [
      t("Encuentra textos en otro idioma"),
      percentage(metrics.crossLanguageRecall),
    ],
    [t("Tiempo medio por consulta"), decimal(metrics.meanLatencyMs, 1, " ms")],
    [
      t("Fragmentos de texto (tokens) estimados"),
      decimal(metrics.meanEstimatedTokens, 0),
    ],
  ].filter((entry): entry is [string, string] => entry[1] !== null);
}

export default async function EvalsPage() {
  const [result, registry] = await Promise.all([
    akp<{ runs: EvalRun[] }>("/v1/evals"),
    akp<{ vaults: Array<{ id: string; name: string }> }>("/v1/vaults"),
  ]);
  const runs = result.runs ?? [];
  const finished = runs.filter((run) => measures(run.metrics).length);
  const baseName = (id: string) =>
    registry.vaults.find((vault) => vault.id === id)?.name ??
    t`Base ${id.slice(0, 8)}`;

  return (
    <main className="admin-page">
      <PageHeader
        title={t("Evaluaciones")}
        help={t(
          "Miden si la búsqueda encuentra lo correcto y si las respuestas citan bien, con preguntas preparadas de antemano.",
        )}
        state={
          <Status tone="quiet">
            {!runs.length
              ? t("Sin evaluaciones")
              : finished.length
                ? t`${finished.length} con resultados de ${runs.length}`
                : `${runs.length} ${runs.length === 1 ? t("pedida, sin resultados") : t("pedidas, ninguna con resultados")}`}
          </Status>
        }
      />

      <Section id="eval-runs" title={t("Evaluaciones registradas")}>
        {runs.length ? (
          <table className="data">
            <thead>
              <tr>
                <th>{t("Base")}</th>
                <th>{t("Estado")}</th>
                {finished.length ? (
                  <>
                    <th className="is-number">{t("Superadas")}</th>
                    <th className="is-number">{t("Encuentra lo correcto")}</th>
                    <th className="is-number">{t("Citas correctas")}</th>
                    <th className="is-number">{t("Sin respaldo")}</th>
                  </>
                ) : (
                  <th>{t("Resultado")}</th>
                )}
                <th className="is-number">{t("Pedida hace")}</th>
                <th>
                  <span className="visually-hidden">{t("Acciones")}</span>
                </th>
              </tr>
            </thead>
            {runs.map((run) => {
              const [label, tone] = STATUS[run.status] ?? [
                run.status,
                "quiet" as const,
              ];
              const values = measures(run.metrics);
              return (
                <ItemRow
                  key={run.id}
                  name={`${baseName(run.vault_id)}, ${dateTimeLabel(run.created_at)}`}
                  toggle={t("Detalle")}
                  columns={finished.length ? 8 : 5}
                  cells={
                    <>
                      <td className="item-name">
                        <strong>{baseName(run.vault_id)}</strong>
                        <small>
                          {t("Juego de preguntas ")}
                          {run.eval_pack}
                        </small>
                      </td>
                      <td data-label={t("Estado")}>
                        <Status tone={tone}>{label}</Status>
                      </td>
                      {finished.length ? (
                        <>
                          <td data-label={t("Superadas")} className="is-number">
                            {measured(run.metrics.cases)
                              ? t`${run.metrics.passed ?? 0} de ${run.metrics.cases}`
                              : "—"}
                          </td>
                          <td data-label={t("Encuentra")} className="is-number">
                            {percentage(run.metrics.meanRecallAt10) ?? "—"}
                          </td>
                          <td data-label={t("Citas")} className="is-number">
                            {percentage(run.metrics.meanCitationPrecision) ??
                              "—"}
                          </td>
                          <td
                            data-label={t("Sin respaldo")}
                            className="is-number"
                          >
                            {percentage(run.metrics.unsupportedAnswerRate) ??
                              "—"}
                          </td>
                        </>
                      ) : (
                        <td data-label={t("Resultado")}>
                          {run.status === "REQUESTED"
                            ? t(
                                "Quedó pedida al cambiar la base. Aún no hay nada que comparar.",
                              )
                            : t("No guardó resultados.")}
                        </td>
                      )}
                      <td data-label={t("Hace")} className="is-number">
                        {relativeTime(run.created_at)}
                      </td>
                    </>
                  }
                >
                  {measured(run.metrics.criticalFailures) ? (
                    <p>
                      {run.metrics.criticalFailures}{" "}
                      {run.metrics.criticalFailures === 1
                        ? t("fallo crítico")
                        : t("fallos críticos")}
                      .
                    </p>
                  ) : null}
                  {values.length ? (
                    <dl className="facts">
                      {values.map(([name, value]) => (
                        <div key={name} style={{ display: "contents" }}>
                          <dt>{name}</dt>
                          <dd>{value}</dd>
                        </div>
                      ))}
                    </dl>
                  ) : null}
                  <Facts
                    items={[
                      [t("Evaluación"), run.id],
                      [t("Pedida el"), dateTimeLabel(run.created_at)],
                      [t("Versión de los documentos"), run.corpus_revision],
                      [t("Estado"), run.status],
                    ]}
                  />
                  <RawData
                    name={t("Registro completo")}
                    file="evaluacion.json"
                    value={JSON.stringify(run, null, 2)}
                  />
                </ItemRow>
              );
            })}
          </table>
        ) : (
          <Empty
            action={
              <Link className="button" href="/admin/assurance">
                {t("Ver los controles de calidad")}
              </Link>
            }
          >
            {t(
              "No hay evaluaciones en las bases que puedes ver. Mientras tanto, los controles de calidad revisan el conocimiento por su cuenta.",
            )}
          </Empty>
        )}
      </Section>

      <aside className="page-note" aria-labelledby="eval-limits">
        <h2 id="eval-limits">{t("Qué demuestran y qué no")}</h2>
        <p className="muted">
          {t("Que pase no garantiza la calidad en el uso real.")}
        </p>
      </aside>
    </main>
  );
}
