import { issueText } from "../../../lib/validation-issues";
import { RawData } from "../../components/raw-data";
import {
  Notice,
  Row,
  Rows,
  Section,
  Status,
  TechDetails,
  type Tone,
} from "../../components/ui";
import { describeFinding } from "../../../lib/findings";
import { codeLabel, dateTimeLabel } from "../../../lib/labels";
import {
  asRecord,
  asStrings,
  type JsonRecord,
  type NormalizedReviewManifest,
} from "../../../lib/review-manifest";
import {
  derivationLabel,
  quantity,
  sentenceList,
} from "../../../lib/work-labels";
import { Record, Records } from "../../work/records";

/** A stored value as text; structured values keep their whole content. */
export function technical(value: unknown): string {
  if (typeof value === "string") return value || "Sin indicar";
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  if (value === null || value === undefined) return "Sin indicar";
  return JSON.stringify(value);
}

const SEVERITY_TONES: Readonly<Record<string, Tone>> = {
  CRITICAL: "critical",
  ERROR: "critical",
  HIGH: "attention",
  WARNING: "attention",
};

function severity(value: unknown) {
  const code = typeof value === "string" ? value.toUpperCase() : "";
  const word =
    code === "ERROR"
      ? "Error"
      : code === "WARNING"
        ? "Aviso"
        : code
          ? `Gravedad ${codeLabel(code).toLowerCase()}`
          : "Sin gravedad indicada";
  return <Status tone={SEVERITY_TONES[code] ?? "quiet"}>{word}</Status>;
}

const ACTION_WORDS: Readonly<Record<string, string>> = {
  CREATE: "Crear",
  UPDATE: "Modificar",
  SUPERSEDE: "Sustituir",
  ARCHIVE: "Archivar",
  DELETE: "Eliminar",
};

const actionWord = (value: unknown) =>
  typeof value === "string" ? (ACTION_WORDS[value] ?? value) : "Sin indicar";

const DISPOSITION_WORDS: Readonly<Record<string, string>> = {
  NEW: "Conocimiento nuevo",
  UPDATE: "Cambia algo que ya existe",
  DISPUTED: "Contradice algo que ya existe",
  NO_MATERIAL: "Sin contenido aprovechable",
};

interface DetailedReview {
  id: string;
  author_id?: string | null;
  base_commit?: string;
  head_commit?: string;
  merged_commit?: string | null;
  comments?: JsonRecord[];
  assuranceFindings?: JsonRecord[];
  graphImpact?: JsonRecord[];
  codeImpact?: JsonRecord[];
  temporalImpact?: { head: JsonRecord | null; facts: JsonRecord[] };
  affectedEvals?: JsonRecord[];
  affectedTests?: JsonRecord[];
}

/**
 * Everything around the change. A part with nothing in it is named in one
 * closing sentence instead of taking a heading of its own.
 */
export function ReviewDetails({
  review,
  impact,
  validation,
  manifest,
  issues,
  rule,
}: {
  review: DetailedReview;
  impact: JsonRecord;
  validation: JsonRecord;
  manifest: NormalizedReviewManifest;
  issues: JsonRecord[];
  rule: Array<[string, string | null | undefined]>;
}) {
  const {
    identity,
    existingCandidates,
    candidates,
    contradictions,
    proposedChanges,
    probes,
    impactedIds,
    warnings,
  } = manifest;
  const comments = review.comments ?? [];
  const findings = review.assuranceFindings ?? [];
  const documents = review.graphImpact ?? [];
  const facts = review.temporalImpact?.facts ?? [];
  const code = review.codeImpact ?? [];
  const tests = review.affectedTests ?? [];
  const evaluations = review.affectedEvals ?? [];
  const disposition =
    typeof impact.disposition === "string" ? impact.disposition : null;
  const reasons = proposedChanges.flatMap((change) =>
    asStrings(change.reasons),
  );
  const openProbes = probes.filter((probe) => probe.passed !== true);
  const affects =
    impactedIds.length +
    documents.length +
    facts.length +
    code.length +
    tests.length +
    evaluations.length;

  const empty = [
    comments.length ? null : "comentarios",
    candidates.length ? null : "afirmaciones extraídas",
    existingCandidates.length ? null : "conocimiento parecido",
    impactedIds.length || documents.length ? null : "documentos relacionados",
    facts.length ? null : "hechos con fecha",
    code.length ? null : "código relacionado",
    tests.length ? null : "pruebas afectadas",
    evaluations.length ? null : "evaluaciones afectadas",
    findings.length ? null : "avisos de los controles de calidad",
  ].filter((item): item is string => item !== null);

  return (
    <div className="review-more">
      {issues.length || warnings.length ? (
        <Section id="review-issues" title="Problemas detectados">
          {warnings.map((warning) => (
            <Notice key={warning} tone="attention">
              <p>{warning}</p>
            </Notice>
          ))}
          {issues.length ? (
            <Rows>
              {issues.map((issue, index) => (
                <Row
                  key={index}
                  title={issueText(issue)}
                  status={severity(issue.severity)}
                  detail={
                    <TechDetails
                      items={[
                        ["Ruta", issue.path ? technical(issue.path) : null],
                        ["Código", issue.code ? technical(issue.code) : null],
                        [
                          "Aviso original",
                          issue.message ? technical(issue.message) : null,
                        ],
                      ]}
                    />
                  }
                />
              ))}
            </Rows>
          ) : null}
        </Section>
      ) : null}

      {contradictions.length ? (
        <Section
          id="review-contradictions"
          title="Contradicciones"
          description="Lo que propone choca con conocimiento que ya existe."
        >
          <Rows>
            {contradictions.map((conflict, index) => (
              <Row
                key={String(
                  conflict.candidateId ?? conflict.candidate_id ?? index,
                )}
                title={technical(conflict.explanation ?? conflict.reason)}
                status={severity(conflict.severity)}
                detail={
                  <TechDetails
                    items={[
                      [
                        "Estado propuesto",
                        conflict.proposedStatus
                          ? technical(conflict.proposedStatus)
                          : null,
                      ],
                      [
                        "Afirmación propuesta",
                        technical(
                          conflict.candidateId ??
                            conflict.candidate_id ??
                            conflict.candidate,
                        ),
                      ],
                      [
                        "Documento existente",
                        technical(
                          conflict.existingDocumentId ??
                            conflict.existing_document_id ??
                            conflict.existing,
                        ),
                      ],
                      [
                        "Evidencia",
                        asStrings(
                          conflict.evidenceIds ??
                            conflict.evidence_ids ??
                            conflict.evidence,
                        ).join(", "),
                      ],
                    ]}
                  />
                }
              />
            ))}
          </Rows>
        </Section>
      ) : null}

      {findings.length ? (
        <Section
          id="review-findings"
          title="Avisos de los controles de calidad"
          description="Problemas abiertos sobre los documentos que cambian."
        >
          <Rows>
            {findings.map((finding, index) => {
              const about = describeFinding(
                technical(finding.code),
                technical(finding.summary),
              );
              return (
                <Row
                  key={String(finding.id ?? index)}
                  title={about.title}
                  status={severity(finding.severity)}
                  summary={about.impact}
                  detail={
                    <TechDetails
                      items={[
                        ["Código", technical(finding.code)],
                        ["Mensaje original", technical(finding.summary)],
                        ["Detector", technical(finding.detector)],
                        ["Estado", codeLabel(technical(finding.status))],
                      ]}
                    />
                  }
                />
              );
            })}
          </Rows>
        </Section>
      ) : null}

      {comments.length ? (
        <Section id="review-comments" title="Comentarios de revisión">
          <Rows>
            {comments.map((comment, index) => (
              <Row
                key={String(comment.id ?? index)}
                title={technical(comment.body)}
                meta={[
                  dateTimeLabel(technical(comment.created_at)),
                  comment.path
                    ? `${technical(comment.path)}, línea ${technical(comment.line)}`
                    : null,
                ]}
              />
            ))}
          </Rows>
        </Section>
      ) : null}

      {openProbes.length ? (
        <Section
          id="review-probes"
          title="Preguntas de comprobación"
          description="Lo que se comprobó automáticamente sobre el texto propuesto."
        >
          <Rows>
            {openProbes.map((probe, index) => (
              <Row
                key={String(probe.id ?? index)}
                title={technical(
                  probe.question ?? probe.description ?? probe.method,
                )}
                status={
                  typeof probe.passed === "boolean" ? (
                    <Status tone={probe.passed ? "ok" : "critical"}>
                      {probe.passed ? "Superada" : "No superada"}
                    </Status>
                  ) : (
                    <Status tone="attention">Pendiente</Status>
                  )
                }
                meta={[
                  probe.criticality
                    ? `Importancia ${codeLabel(technical(probe.criticality)).toLowerCase()}`
                    : null,
                ]}
                detail={
                  <TechDetails
                    items={[
                      ["Método", probe.method ? technical(probe.method) : null],
                      [
                        "Evidencia",
                        asStrings(probe.evidenceIds ?? probe.evidence_ids).join(
                          ", ",
                        ),
                      ],
                    ]}
                  />
                }
              />
            ))}
          </Rows>
        </Section>
      ) : null}

      {candidates.length ? (
        <Section
          id="review-candidates"
          title="Afirmaciones extraídas"
          description="Las que el compilador propone a partir de la fuente. Son un borrador."
        >
          <Rows>
            {candidates.map((candidate, index) => (
              <Row
                key={String(
                  candidate.candidateId ?? candidate.candidate_id ?? index,
                )}
                title={technical(candidate.statement)}
                summary={candidate.scope ? technical(candidate.scope) : null}
                meta={[
                  actionWord(
                    candidate.proposedAction ?? candidate.proposed_action,
                  ),
                  candidate.confidence === undefined
                    ? null
                    : `Confianza del modelo: ${technical(candidate.confidence)}`,
                ]}
                detail={
                  <TechDetails
                    items={[
                      [
                        "Tipo",
                        candidate.kind ? technical(candidate.kind) : null,
                      ],
                      [
                        "Documento existente",
                        typeof candidate.existingDocumentId === "string"
                          ? candidate.existingDocumentId
                          : null,
                      ],
                      [
                        "Evidencia",
                        asStrings(
                          candidate.evidenceIds ?? candidate.evidence_ids,
                        ).join(", "),
                      ],
                    ]}
                  />
                }
              />
            ))}
          </Rows>
        </Section>
      ) : null}

      {existingCandidates.length ? (
        <Section
          id="review-existing"
          title="Conocimiento parecido que ya existe"
          description="Se comparó con esto para no repetirlo."
        >
          <Rows>
            {existingCandidates.map((candidate, index) => (
              <Row
                key={String(candidate.documentId ?? index)}
                title={technical(candidate.title)}
                summary={sentenceList(asStrings(candidate.reasons)) || null}
                detail={
                  <TechDetails
                    items={[
                      ["Ruta", technical(candidate.path)],
                      ["Tipo", technical(candidate.type)],
                      ["Confianza", technical(candidate.trust)],
                      ["Puntuación", technical(candidate.score)],
                    ]}
                  />
                }
              />
            ))}
          </Rows>
        </Section>
      ) : null}

      {affects ? (
        <Section
          id="review-affects"
          title="A qué afecta"
          description="Lo que está vinculado a los documentos que cambian."
        >
          <Rows>
            {impactedIds.length ? (
              <Row
                title={quantity(
                  impactedIds.length,
                  "documento cambiaría de significado",
                  "documentos cambiarían de significado",
                )}
                detail={
                  <TechDetails
                    summary="Ver los documentos"
                    items={impactedIds.map((documentId, index) => [
                      `Documento ${index + 1}`,
                      documentId,
                    ])}
                  />
                }
              />
            ) : null}
            {documents.map((edge, index) => (
              <Row
                key={`d-${String(edge.id ?? index)}`}
                title={`${technical(edge.from_external_id ?? edge.from)} se relaciona con ${technical(edge.to_external_id ?? edge.to)}`}
                detail={
                  <TechDetails
                    items={[
                      ["Relación", technical(edge.relation_type)],
                      ["Procedencia", technical(edge.provenance)],
                    ]}
                  />
                }
              />
            ))}
            {facts.map((fact, index) => (
              <Row
                key={`f-${String(fact.id ?? index)}`}
                title={`${technical(fact.subject_ref)} ${technical(fact.predicate)} ${technical(fact.object)}`}
                summary={`Vale desde ${dateTimeLabel(technical(fact.valid_from))}${
                  fact.valid_to
                    ? ` hasta ${dateTimeLabel(technical(fact.valid_to))}`
                    : " y sigue vigente"
                }.`}
                meta={[
                  `Registrado el ${dateTimeLabel(technical(fact.recorded_at))}`,
                ]}
              />
            ))}
            {code.map((link, index) => (
              <Row
                key={`c-${String(link.id ?? index)}`}
                title={`Código en ${technical(link.code_repository)}`}
                detail={
                  <TechDetails
                    items={[
                      ["Versión del código", technical(link.code_commit_sha)],
                      ["Relación", technical(link.relation_type)],
                      [
                        "Elemento",
                        technical(
                          asRecord(link.code_node_identity).canonicalKey,
                        ),
                      ],
                    ]}
                  />
                }
              />
            ))}
            {tests.map((test, index) => (
              <Row
                key={`t-${String(test.test_node_id ?? index)}`}
                title={`Prueba ${technical(test.canonical_key)}`}
                summary={derivationLabel(technical(test.derivation))}
                detail={
                  <TechDetails
                    items={[
                      ["Confianza", technical(test.confidence)],
                      ["Versión", technical(test.provenance_revision)],
                    ]}
                  />
                }
              />
            ))}
            {evaluations.map((evaluation, index) => (
              <Row
                key={`e-${String(evaluation.event_id ?? index)}`}
                title="Evaluación automática de la base"
                summary={
                  evaluation.status && evaluation.status !== "REQUESTED"
                    ? "Se pidió al publicar y consta su estado."
                    : "Se pidió al publicar y todavía no consta resultado."
                }
                detail={
                  <TechDetails
                    items={[
                      ["Conjunto", technical(evaluation.eval_pack)],
                      ["Estado", technical(evaluation.status ?? "REQUESTED")],
                      [
                        "Versión evaluada",
                        technical(evaluation.corpus_revision),
                      ],
                    ]}
                  />
                }
              />
            ))}
          </Rows>
        </Section>
      ) : null}

      <Records id="registro">
        {empty.length ? (
          <p className="is-wide">
            En esta propuesta no hay {sentenceList(empty)}.
          </p>
        ) : null}
        <Record
          title="Versiones e identificadores"
          items={[
            ["Revisión", review.id],
            ["Autor", review.author_id],
            ["Versión de partida", review.base_commit],
            ["Versión propuesta", review.head_commit],
            ["Versión publicada", review.merged_commit ?? "No publicada"],
            [
              "Vigencia registrada",
              review.temporalImpact?.head
                ? technical(review.temporalImpact.head.revision_hash)
                : "Sin revisión",
            ],
          ]}
        />
        <Record title="Regla de revisión" items={rule} />
        <Record
          title="Cómo se preparó"
          items={[
            [
              "Resultado",
              disposition
                ? `${DISPOSITION_WORDS[disposition] ?? disposition} (${disposition})`
                : null,
            ],
            [
              "Identidad del documento",
              identity.classification
                ? technical(identity.classification)
                : null,
            ],
            [
              "Motivo de la identidad",
              identity.reason ? technical(identity.reason) : null,
            ],
            [
              "Documento existente",
              typeof identity.existingDocumentId === "string"
                ? identity.existingDocumentId
                : null,
            ],
            [
              "Otros documentos posibles",
              asStrings(identity.candidates).join(", "),
            ],
            ...proposedChanges.map((change, index): [string, string] => [
              `Archivo ${index + 1}`,
              `${actionWord(change.operation)}: ${technical(change.path)}`,
            ]),
            ...reasons.map((reason, index): [string, string] => [
              `Motivo ${index + 1}`,
              reason,
            ]),
          ]}
        />
        {probes.length > openProbes.length ? (
          <Record
            title="Preguntas de comprobación superadas"
            items={probes
              .filter((probe) => probe.passed === true)
              .flatMap((probe, index): Array<[string, string]> => [
                [
                  `Pregunta ${index + 1}`,
                  technical(
                    probe.question ?? probe.description ?? probe.method,
                  ),
                ],
                [
                  `Evidencia ${index + 1}`,
                  asStrings(probe.evidenceIds ?? probe.evidence_ids).join(", "),
                ],
                [
                  `Método ${index + 1}`,
                  [
                    probe.method ? technical(probe.method) : "",
                    probe.criticality
                      ? `importancia ${codeLabel(technical(probe.criticality)).toLowerCase()}`
                      : "",
                  ]
                    .filter(Boolean)
                    .join(", "),
                ],
              ])}
          />
        ) : null}
        <RawData
          name="Registro completo"
          file="revision.json"
          value={JSON.stringify({ impact, validation }, null, 2)}
        />
      </Records>
    </div>
  );
}
