import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  Authority,
  Notice,
  PageHeader,
  Section,
  Status,
  TechDetails,
} from "../../components/ui";
import { akp, akpPage, akpOptional } from "../../../lib/api";
import { codeLabel, dateTimeLabel, roleLabel } from "../../../lib/labels";
import { parseDiff } from "../../../lib/proposal-text";
import {
  asRecord,
  asRecords,
  asStrings,
  contradictionsChecked,
  locatorText,
  normalizeReviewManifest,
  promotionOrigin,
} from "../../../lib/review-manifest";
import { describeReview } from "../../../lib/review-title";
import { errorCode } from "../../../lib/settings";
import { APPROVAL_REFUSALS } from "../../../lib/team-policies";
import { quantity, reviewState, sentenceList } from "../../../lib/work-labels";
import { Proposal } from "./proposal";
import { ReviewDetails, technical } from "./review-details";

interface ReviewResponse {
  id: string;
  space_id: string;
  vault_id?: string | null;
  author_id?: string | null;
  status: string;
  created_at?: string;
  updated_at?: string;
  decision_at?: string | null;
  base_commit?: string;
  head_commit?: string;
  merged_commit?: string | null;
  decision_reason?: string | null;
  impact_manifest?: Record<string, unknown>;
  validation_report?: Record<string, unknown>;
  comments?: Array<Record<string, unknown>>;
  reviewPolicy?: Record<string, unknown>;
  approvalProgress?: {
    reviewRound: number;
    count: number;
    minimumApprovals: number;
    remainingApprovals: number;
    pinned: boolean;
  };
  approvals?: Array<Record<string, unknown>>;
  evidenceDetails?: Array<Record<string, unknown>>;
  assuranceFindings?: Array<Record<string, unknown>>;
  graphImpact?: Array<Record<string, unknown>>;
  codeImpact?: Array<Record<string, unknown>>;
  temporalImpact?: {
    head: Record<string, unknown> | null;
    facts: Array<Record<string, unknown>>;
  };
  affectedEvals?: Array<Record<string, unknown>>;
  affectedTests?: Array<Record<string, unknown>>;
  diff?: string;
}

interface ReviewListRow {
  id: string;
  author_name?: string | null;
  vault_name?: string | null;
}

interface OperatorMe {
  actor: {
    id?: string;
    memberships: Array<{
      spaceId: string;
      pathPrefix: string | null;
      permissions: string[];
    }>;
  } | null;
}

/** Who the review rule lets approve; the API decides it again. */
function approvers(policy: Record<string, unknown> | undefined): string {
  return sentenceList(asStrings(policy?.allowedRoles).map(roleLabel));
}

function approvalEffect(progress: ReviewResponse["approvalProgress"]): string {
  const remaining = progress?.remainingApprovals ?? 0;
  return remaining > 1
    ? `Tu aprobación queda registrada. La propuesta se publicará como conocimiento aprobado cuando reúna las ${remaining} aprobaciones que faltan.`
    : "La propuesta se publica como conocimiento aprobado: las respuestas y los agentes podrán citarla en cuanto la búsqueda se actualice.";
}

export default async function ReviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ refused?: string }>;
}) {
  const { id } = await params;
  const { refused } = await searchParams;
  const refusal =
    typeof refused === "string" && Object.hasOwn(APPROVAL_REFUSALS, refused)
      ? APPROVAL_REFUSALS[refused]
      : undefined;
  const [review, me] = await Promise.all([
    akpPage<ReviewResponse>(`/v1/reviews/${id}`),
    akp<OperatorMe>("/v1/operator/me"),
  ]);
  // Only the list names the author and the base.
  const sameState =
    (
      await akpOptional<{ reviews: ReviewListRow[] }>(
        `/v1/reviews?status=${encodeURIComponent(review.status)}`,
      )
    )?.reviews ?? [];
  const listed = sameState.find((row) => row.id === review.id);
  const waiting =
    review.status === "PENDING"
      ? sameState.filter((row) => row.id !== review.id).length
      : 0;

  const impact = review.impact_manifest ?? {};
  const validation = review.validation_report ?? {};
  const manifest = normalizeReviewManifest(impact, validation);
  const { evidence, evidenceIds, contradictions, probes } = manifest;
  const origin = promotionOrigin(impact);
  const about = describeReview(review);
  const state = reviewState(review.status);
  const sourceId = typeof impact.sourceId === "string" ? impact.sourceId : null;
  const automaticDraft =
    asRecord(impact.compilation).mode === "SOURCE_SUMMARY_FALLBACK";
  const files = parseDiff(review.diff ?? "");
  const approvals = review.approvals ?? [];
  const evidenceDetails = review.evidenceDetails ?? [];
  const assuranceFindings = review.assuranceFindings ?? [];
  const issues = asRecords(validation.issues);
  const progress = review.approvalProgress;

  const memberships = me.actor?.memberships ?? [];
  const reviewMembership = memberships.find(
    (membership) =>
      membership.spaceId === review.space_id &&
      membership.permissions.includes("knowledge:review"),
  );
  const adminMembership = memberships.find(
    (membership) =>
      membership.spaceId === review.space_id &&
      membership.permissions.includes("admin"),
  );
  const canDecide = Boolean(reviewMembership);
  const canApprove = reviewMembership?.pathPrefix === null;
  const canRollback = adminMembership?.pathPrefix === null;
  const pending = ["PENDING", "CHANGES_REQUESTED"].includes(review.status);
  const own = Boolean(me.actor?.id) && me.actor?.id === review.author_id;

  const failedProbes = probes.filter((probe) => probe.passed === false).length;
  const passedProbes = probes.filter((probe) => probe.passed === true).length;
  const detailedIds = new Set(evidenceDetails.map((entry) => entry.id));
  const otherEvidence = evidenceIds.filter((item) => !detailedIds.has(item));

  async function decide(formData: FormData) {
    "use server";
    const decision = String(formData.get("decision") ?? "");
    const reason = String(formData.get("reason") ?? "").trim();
    const idempotencyKey = String(formData.get("idempotencyKey") ?? "");
    let refusedCode = "";
    try {
      await akp(`/v1/reviews/${id}/decision`, {
        method: "POST",
        headers: { "idempotency-key": idempotencyKey },
        body: JSON.stringify({ decision, reason }),
      });
    } catch (error) {
      // A refusal this page can explain returns to it; anything else, the
      // redirect to sign in included, keeps its own handling.
      refusedCode = errorCode(error);
      if (!Object.hasOwn(APPROVAL_REFUSALS, refusedCode)) throw error;
    }
    revalidatePath(`/reviews/${id}`);
    redirect(`/reviews/${id}${refusedCode ? `?refused=${refusedCode}` : ""}`);
  }

  async function rollback(formData: FormData) {
    "use server";
    const reason = String(formData.get("reason") ?? "").trim();
    const idempotencyKey = String(formData.get("idempotencyKey") ?? "");
    await akp(`/v1/reviews/${id}/rollback`, {
      method: "POST",
      headers: { "idempotency-key": idempotencyKey },
      body: JSON.stringify({ reason }),
    });
    revalidatePath(`/reviews/${id}`);
  }

  return (
    <main>
      <PageHeader
        title={about.title}
        description={about.reason ?? state.meaning}
        state={
          <>
            {review.status === "APPROVED" ? (
              <Authority kind="approved" label={state.label} />
            ) : (
              <Status tone={state.tone}>{state.label}</Status>
            )}
            {pending ? <Authority kind="draft" /> : null}
            <span>{about.kind}</span>
            {listed?.vault_name ? <span>{listed.vault_name}</span> : null}
            {listed?.author_name ? (
              <span>Propuesta de {listed.author_name}</span>
            ) : null}
            {review.created_at ? (
              <span>{dateTimeLabel(review.created_at)}</span>
            ) : null}
          </>
        }
        actions={
          pending && canDecide ? (
            <a className="button review-jump" href="#decision">
              Ir a la decisión
            </a>
          ) : null
        }
      />

      {pending && refusal ? (
        <Notice
          tone="critical"
          role="alert"
          title="No puedes aprobar esta propuesta"
        >
          <p>{refusal.why}</p>
          <p>{refusal.next}</p>
          {review.vault_id ? (
            <p>
              <Link href={`/admin/team-policies?vaultId=${review.vault_id}`}>
                Ver las políticas del equipo
              </Link>
            </p>
          ) : null}
        </Notice>
      ) : null}

      {origin ? (
        <section className="review-origin" aria-labelledby="review-origin">
          <h2 id="review-origin">Propuesta por un agente</h2>
          <p>
            Un agente pidió publicar lo que registró en su{" "}
            <Link href={`/sessions/${origin.sessionId}`}>
              sesión de trabajo
            </Link>
            .{" "}
            {pending
              ? "Nada se publica hasta que una persona lo aprueba aquí."
              : null}{" "}
            {origin.findingEventIds.length
              ? `Se apoya en ${origin.findingEventIds.length === 1 ? "el hallazgo" : "los hallazgos"} ${sentenceList(origin.findingEventIds.map((eventId) => `nº ${eventId}`))} de esa sesión.`
              : "No cita hallazgos de la sesión."}
          </p>
        </section>
      ) : null}

      <div className="review-layout">
        <div className="review-change">
          {files.length ? (
            <Proposal
              files={files}
              diff={review.diff ?? ""}
              note={
                automaticDraft
                  ? "Es el texto extraído del documento, sin que ningún modelo lo interpretara. Compáralo con el original antes de aprobarlo."
                  : null
              }
            />
          ) : (
            <Notice
              tone="attention"
              title="No se puede mostrar el texto del cambio"
            >
              <p>
                El servidor no devolvió ninguna diferencia. No apruebes un
                cambio que no puedes leer.
              </p>
              {about.paths.length ? (
                <TechDetails
                  summary="Documentos que nombra la propuesta"
                  items={about.paths.map((path, index) => [
                    `Ruta ${index + 1}`,
                    path,
                  ])}
                />
              ) : null}
            </Notice>
          )}

          <Section
            id="review-evidence"
            title="En qué se apoya"
            action={
              sourceId ? (
                <Link href={`/sources/${sourceId}`}>Abrir la fuente</Link>
              ) : null
            }
          >
            {evidenceDetails.length ? (
              evidenceDetails.map((entry, index) => (
                <article className="passage" key={String(entry.id ?? index)}>
                  <p className="passage-head">
                    <Authority kind="source" />
                    {typeof entry.source_id === "string" ? (
                      <Link href={`/sources/${entry.source_id}`}>
                        {technical(entry.source_title ?? entry.source_id)}
                      </Link>
                    ) : (
                      <strong>{technical(entry.source_title)}</strong>
                    )}
                    <span>{locatorText(entry.locator)}</span>
                  </p>
                  <blockquote>{technical(entry.excerpt)}</blockquote>
                  <TechDetails
                    items={[
                      ["Evidencia", technical(entry.id)],
                      ["Posición", technical(entry.locator)],
                    ]}
                  />
                </article>
              ))
            ) : (
              <p className="section-body">
                {sourceId
                  ? "Procede de un documento subido. Ningún pasaje concreto está enlazado: abre la fuente para comprobarlo."
                  : origin
                    ? "Se apoya en lo que el agente registró en su sesión. No hay pasajes de documentos enlazados."
                    : "No hay pasajes enlazados. Quien la apruebe responde de comprobar de dónde sale."}
              </p>
            )}
            {otherEvidence.length ? (
              <TechDetails
                summary={`Evidencia citada sin texto disponible (${otherEvidence.length})`}
                items={otherEvidence.map((item, index) => {
                  const cited = evidence.find((entry) => entry.id === item);
                  const place = locatorText(cited?.locator);
                  return [
                    `Evidencia ${index + 1}${place ? `, ${place.toLowerCase()}` : ""}`,
                    typeof cited?.excerptHash === "string"
                      ? `${item} (huella ${cited.excerptHash})`
                      : item,
                  ];
                })}
              />
            ) : null}
          </Section>
        </div>

        <aside
          className={`review-decision ${pending ? "is-open" : ""}`}
          id="decision"
          aria-labelledby="review-decision"
        >
          <h2 id="review-decision">{pending ? "Decisión" : "Resultado"}</h2>
          <p className="review-progress">
            {pending && progress
              ? progress.remainingApprovals
                ? `${progress.remainingApprovals === 1 ? "Falta" : "Faltan"} ${quantity(progress.remainingApprovals, "aprobación", "aprobaciones")}`
                : "Tiene las aprobaciones necesarias"
              : state.meaning}
          </p>
          {review.decision_reason &&
          !approvals.some(
            (approval) => approval.reason === review.decision_reason,
          ) ? (
            <p>
              <strong>Motivo de la decisión:</strong> {review.decision_reason}
            </p>
          ) : null}
          {review.decision_at ? (
            <p className="muted">
              Decidida el {dateTimeLabel(review.decision_at)}
            </p>
          ) : null}

          <ul className="review-checks">
            <li>
              Validación automática
              {issues.length ? (
                <Status tone="attention">
                  {quantity(issues.length, "problema", "problemas")}
                </Status>
              ) : (
                <Status tone="ok">Sin problemas</Status>
              )}
            </li>
            <li>
              Contradicciones
              {contradictions.length ? (
                <Status tone="critical">
                  {quantity(contradictions.length, "detectada", "detectadas")}
                </Status>
              ) : contradictionsChecked(impact) ? (
                <Status tone="quiet">Ninguna registrada</Status>
              ) : (
                <Status tone="attention">Sin comprobar</Status>
              )}
            </li>
            {probes.length ? (
              <li>
                Comprobaciones
                <Status
                  tone={
                    failedProbes
                      ? "critical"
                      : passedProbes === probes.length
                        ? "ok"
                        : "attention"
                  }
                >
                  {passedProbes} de {probes.length} superadas
                </Status>
              </li>
            ) : null}
            {assuranceFindings.length ? (
              <li>
                Controles de calidad
                <Status tone="attention">
                  {quantity(assuranceFindings.length, "aviso", "avisos")}
                </Status>
              </li>
            ) : null}
          </ul>

          {pending && canDecide ? (
            <form action={decide} className="review-form">
              <input
                type="hidden"
                name="idempotencyKey"
                value={`web-review-${id}-${randomUUID()}`}
              />
              <label>
                Razón
                <input
                  name="reason"
                  required
                  minLength={3}
                  aria-describedby="reason-hint"
                />
              </label>
              <p className="muted" id="reason-hint">
                Obligatoria: queda guardada con la decisión.
              </p>
              {own ? (
                <p className="muted">
                  La propuesta está a tu nombre. Las políticas del equipo pueden
                  exigir que la apruebe otra persona.
                </p>
              ) : null}
              {canApprove ? (
                <>
                  <button
                    className="button-primary"
                    name="decision"
                    value="APPROVE"
                    aria-describedby="approve-effect"
                  >
                    Aprobar y publicar
                  </button>
                  <p className="muted" id="approve-effect">
                    {approvalEffect(progress)}
                  </p>
                </>
              ) : (
                <p className="muted">
                  Para aprobar hace falta permiso de revisión sobre toda la
                  base, no solo sobre una parte. Sí puedes pedir cambios o
                  rechazarla.
                </p>
              )}
              <div className="actions">
                <button
                  name="decision"
                  value="REQUEST_CHANGES"
                  aria-describedby="other-effects"
                >
                  Solicitar cambios
                </button>
                <button
                  name="decision"
                  value="REJECT"
                  aria-describedby="other-effects"
                >
                  Rechazar
                </button>
              </div>
              <p className="muted" id="other-effects">
                Solicitar cambios la devuelve a su autor para que la corrija.
                Rechazar la cierra sin publicar nada y no se puede deshacer.
              </p>
            </form>
          ) : pending ? (
            <p>Esta sesión puede leer la revisión, pero no decidirla.</p>
          ) : null}

          <dl className="facts review-rule">
            <dt>Aprobaciones</dt>
            <dd>
              {progress
                ? `${progress.count} de ${progress.minimumApprovals}`
                : "No consta"}
            </dd>
            <dt>Pueden aprobar</dt>
            <dd>{approvers(review.reviewPolicy) || "No consta"}</dd>
          </dl>
          {approvals.length ? (
            <ul className="review-approvals">
              {approvals.map((approval, index) => {
                const role =
                  approval.reviewer_role ??
                  approval.reviewerRole ??
                  approval.principal_kind;
                return (
                  <li key={String(approval.id ?? index)}>
                    Aprobó alguien con el rol{" "}
                    {typeof role === "string" ? roleLabel(role) : "sin indicar"}
                    : {technical(approval.reason)}
                    <br />
                    <span className="muted">
                      {dateTimeLabel(
                        technical(approval.created_at ?? approval.createdAt),
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : null}
          {review.status === "APPROVED" && canRollback ? (
            <form action={rollback} className="review-form review-rollback">
              <h3>Deshacer la publicación</h3>
              <p className="muted">
                Publica una versión nueva que retira los cambios de esta
                propuesta. El historial se conserva y las demás propuestas no se
                tocan. La búsqueda se actualiza después. Desde aquí no se puede
                volver a publicar: haría falta otra propuesta.
              </p>
              <input
                type="hidden"
                name="idempotencyKey"
                value={`web-rollback-${id}-${randomUUID()}`}
              />
              <label>
                Motivo
                <input name="reason" required minLength={3} />
              </label>
              <button type="submit" className="button-danger">
                Deshacer la publicación
              </button>
            </form>
          ) : null}
          {waiting ? (
            <p className="review-others">
              <Link href="/reviews?grupo=pendientes">
                {waiting === 1
                  ? "Ver la otra propuesta pendiente"
                  : `Ver las otras ${waiting} pendientes`}
              </Link>
            </p>
          ) : null}
        </aside>

        <ReviewDetails
          review={review}
          impact={impact}
          validation={validation}
          manifest={manifest}
          issues={issues}
          rule={[
            ["Ronda", progress ? String(progress.reviewRound) : null],
            [
              "Reglas",
              progress
                ? progress.pinned
                  ? "Fijadas al abrir la revisión"
                  : "Las vigentes ahora"
                : null,
            ],
            ["Roles", asStrings(review.reviewPolicy?.allowedRoles).join(", ")],
            ["Capa de destino", origin?.targetLayers.join(", ")],
            ...approvals.map((approval, index): [string, string | null] => [
              `Persona que aprobó ${index + 1}`,
              typeof approval.reviewerId === "string"
                ? approval.reviewerId
                : null,
            ]),
          ]}
        />
      </div>
    </main>
  );
}
