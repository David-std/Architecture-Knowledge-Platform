import Link from "next/link";
import { akp } from "../../lib/api";
import { dateTimeLabel } from "../../lib/labels";
import {
  Empty,
  Notice,
  PageHeader,
  Row,
  Rows,
  Section,
  Status,
  TechDetails,
  type Tone,
} from "../components/ui";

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

const STATUS: Readonly<Record<string, [string, Tone]>> = {
  REQUESTED: ["Pedida, sin resultados", "quiet"],
  RUNNING: ["En curso", "quiet"],
  PASSED: ["Sin fallos críticos", "ok"],
  FAILED: ["Con fallos críticos", "critical"],
};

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
      "Encuentra el documento correcto entre los 10 primeros",
      percentage(metrics.meanRecallAt10),
    ],
    [
      "Encuentra el documento correcto entre los 5 primeros",
      percentage(metrics.meanRecallAt5),
    ],
    [
      "Pone lo correcto arriba (MRR, de 0 a 1)",
      decimal(metrics.meanReciprocalRank, 3),
    ],
    [
      "Ordena bien los 10 primeros (nDCG, de 0 a 1)",
      decimal(metrics.meanNdcgAt10, 3),
    ],
    ["Encuentra la evidencia esperada", percentage(metrics.meanEvidenceRecall)],
    ["Citas correctas", percentage(metrics.meanCitationPrecision)],
    [
      "Respuestas sin respaldo (menos es mejor)",
      percentage(metrics.unsupportedAnswerRate),
    ],
    [
      "Se abstiene cuando no hay respuesta",
      percentage(metrics.noAnswerAccuracy),
    ],
    [
      "Encuentra identificadores exactos",
      percentage(metrics.exactIdentifierRecall),
    ],
    [
      "Encuentra textos en otro idioma",
      percentage(metrics.crossLanguageRecall),
    ],
    ["Tiempo medio por consulta", decimal(metrics.meanLatencyMs, 1, " ms")],
    [
      "Fragmentos de texto (tokens) estimados",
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
    `Base ${id.slice(0, 8)}`;

  return (
    <main className="admin-page">
      <PageHeader
        title="Evaluaciones"
        description="Miden si la búsqueda encuentra lo correcto y si las respuestas citan bien, con preguntas preparadas de antemano."
        state={
          <Status tone="quiet">
            {!runs.length
              ? "Sin evaluaciones"
              : finished.length
                ? `${finished.length} con resultados de ${runs.length}`
                : `${runs.length} ${runs.length === 1 ? "pedida, sin resultados" : "pedidas, ninguna con resultados"}`}
          </Status>
        }
      />

      <Notice title="Qué demuestran y qué no">
        <p>
          Cada resultado vale solo para su juego de preguntas y para la versión
          de los documentos que se usó. Que una evaluación pase no demuestra por
          sí solo calidad en el uso real, ni sustituye una prueba con documentos
          reales y preguntas que no se hayan usado para ajustar.
        </p>
      </Notice>

      <Section id="eval-runs" title="Evaluaciones registradas">
        {runs.length ? (
          <Rows>
            {runs.map((run) => {
              const [label, tone] = STATUS[run.status] ?? [
                run.status,
                "quiet" as const,
              ];
              const values = measures(run.metrics);
              return (
                <Row
                  key={run.id}
                  title={baseName(run.vault_id)}
                  status={<Status tone={tone}>{label}</Status>}
                  summary={
                    measured(run.metrics.cases)
                      ? `${run.metrics.passed ?? 0} de ${run.metrics.cases} preguntas superadas, ${run.metrics.criticalFailures ?? 0} fallos críticos.`
                      : run.status === "REQUESTED"
                        ? "Quedó pedida al cambiar la base. Todavía no hay nada que comparar."
                        : "No guardó resultados."
                  }
                  meta={[
                    dateTimeLabel(run.created_at),
                    `Juego de preguntas: ${run.eval_pack}`,
                  ]}
                  detail={
                    <>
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
                      <TechDetails
                        items={[
                          ["Evaluación", run.id],
                          ["Versión de los documentos", run.corpus_revision],
                          ["Estado", run.status],
                        ]}
                      >
                        <pre>{JSON.stringify(run, null, 2)}</pre>
                      </TechDetails>
                    </>
                  }
                />
              );
            })}
          </Rows>
        ) : (
          <Empty
            action={
              <Link className="button" href="/admin/assurance">
                Ver los controles de calidad
              </Link>
            }
          >
            No hay evaluaciones en las bases que puedes ver. Mientras tanto, los
            controles de calidad revisan el conocimiento por su cuenta.
          </Empty>
        )}
      </Section>
    </main>
  );
}
