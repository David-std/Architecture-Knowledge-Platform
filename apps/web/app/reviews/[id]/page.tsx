import { t } from "../../../lib/i18n";
import { InBase } from "../../components/base-menu";
import { ConfirmSubmit } from "../../components/confirm-submit";
import { Help } from "../../components/help";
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
  asStrings,
  contradictionsChecked,
  locatorText,
  normalizeReviewManifest,
  promotionOrigin,
} from "../../../lib/review-manifest";
import { decisionReason } from "../../../lib/team-policies";
import { describeReview } from "../../../lib/review-title";
import { errorCode } from "../../../lib/settings";
import {
  APPROVAL_REFUSALS,
  ROLLBACK_REFUSALS,
} from "../../../lib/team-policies";
import { quantity, reviewState, sentenceList } from "../../../lib/work-labels";
import {
  changeReasons,
  issueWarnings,
  modelWorkWarnings,
  reasonWarnings,
} from "../../../lib/validation-issues";
import { Warnings } from "../warnings";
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
    ? t`Se publicará cuando reúna las ${remaining} aprobaciones que faltan.`
    : t("Las respuestas y los agentes podrán citarla enseguida.");
}

export default async function ReviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ refused?: string; kept?: string }>;
}) {
  const { id } = await params;
  const { refused, kept } = await searchParams;
  const refusal =
    typeof refused === "string" && Object.hasOwn(APPROVAL_REFUSALS, refused)
      ? APPROVAL_REFUSALS[refused]
      : undefined;
  const byPolicy = refused === "REVIEW_PERSON_SELF_APPROVAL_DENIED";
  const undoRefusal =
    typeof kept === "string" && Object.hasOwn(ROLLBACK_REFUSALS, kept)
      ? ROLLBACK_REFUSALS[kept]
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
  const issues = issueWarnings(validation);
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
  const mayComment = memberships.some(
    (membership) =>
      membership.spaceId === review.space_id &&
      ["knowledge:review", "knowledge:propose"].some((permission) =>
        membership.permissions.includes(permission),
      ),
  );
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

  async function comment(formData: FormData) {
    "use server";
    const body = String(formData.get("body") ?? "").trim();
    if (body)
      await akp(`/v1/reviews/${id}/comments`, {
        method: "POST",
        headers: { "idempotency-key": `web-comment-${randomUUID()}` },
        body: JSON.stringify({ body }),
      });
    revalidatePath(`/reviews/${id}`);
  }

  async function rollback(formData: FormData) {
    "use server";
    const reason = String(formData.get("reason") ?? "").trim();
    const idempotencyKey = String(formData.get("idempotencyKey") ?? "");
    let refusedCode = "";
    try {
      await akp(`/v1/reviews/${id}/rollback`, {
        method: "POST",
        headers: { "idempotency-key": idempotencyKey },
        body: JSON.stringify({ reason }),
      });
    } catch (error) {
      refusedCode = errorCode(error);
      if (!Object.hasOwn(ROLLBACK_REFUSALS, refusedCode)) throw error;
    }
    revalidatePath(`/reviews/${id}`);
    redirect(`/reviews/${id}${refusedCode ? `?kept=${refusedCode}` : ""}`);
  }

  return (
    <main>
      <InBase id={review.vault_id} />
      <PageHeader
        title={about.title}
        description={<span className="keeps-lines">{about.reason}</span>}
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
              <span>
                {t("Propuesta de ")}
                {listed.author_name}
              </span>
            ) : null}
            {review.created_at ? (
              <span>{dateTimeLabel(review.created_at)}</span>
            ) : null}
          </>
        }
        actions={
          pending && canDecide ? (
            <a className="button review-jump" href="#decision">
              {t("Ir a la decisión")}
            </a>
          ) : null
        }
      />

      {refusal && (pending || refused === "REVIEW_ALREADY_DECIDED") ? (
        <Notice
          tone="critical"
          role="alert"
          title={
            byPolicy
              ? t("No puedes aprobar esta propuesta")
              : t("No se ha publicado esta propuesta")
          }
        >
          <p>{refusal.why}</p>
          <p>{refusal.next}</p>
          {byPolicy && review.vault_id ? (
            <p>
              <Link href={`/admin/team-policies?vaultId=${review.vault_id}`}>
                {t("Ver las políticas del equipo")}
              </Link>
            </p>
          ) : null}
        </Notice>
      ) : null}
      {review.status === "APPROVED" && undoRefusal ? (
        <Notice
          tone="critical"
          role="alert"
          title={t("No se ha deshecho la publicación")}
        >
          <p>{undoRefusal.why}</p>
          <p>{undoRefusal.next}</p>
        </Notice>
      ) : null}

      {origin ? (
        <section className="review-origin" aria-labelledby="review-origin">
          <h2 id="review-origin">{t("Propuesta por un agente")}</h2>
          <p>
            {t("Un agente pidió publicar lo que registró en su")}{" "}
            <Link href={`/sessions/${origin.sessionId}`}>
              {t("sesión de trabajo")}
            </Link>
            .{" "}
            {pending
              ? t("Nada se publica hasta que una persona lo aprueba aquí.")
              : null}{" "}
            {origin.findingEventIds.length
              ? t`Se apoya en ${origin.findingEventIds.length === 1 ? t("el hallazgo") : t("los hallazgos")} ${sentenceList(origin.findingEventIds.map((eventId) => t`nº ${eventId}`))} de esa sesión.`
              : t("No cita hallazgos de la sesión.")}
          </p>
        </section>
      ) : null}

      <Warnings
        title={pending ? t("Antes de aprobar") : t("Avisos al revisarla")}
        warnings={[
          ...(pending ? modelWorkWarnings(impact.compilation) : []),
          ...issues,
          ...reasonWarnings(changeReasons(impact)),
        ]}
      />

      <div className="review-layout">
        <div className="review-change">
          {files.length ? (
            <Proposal
              files={files}
              diff={review.diff ?? ""}
              note={
                automaticDraft
                  ? t("Es lo que se leyó del original, sin interpretar.")
                  : null
              }
            />
          ) : (
            <Notice
              tone="attention"
              title={t("No se puede mostrar el texto del cambio")}
            >
              <p>
                {t(
                  "El servidor no devolvió ninguna diferencia. No apruebes un cambio que no puedes leer.",
                )}
              </p>
              {about.paths.length ? (
                <TechDetails
                  summary={t("Documentos que nombra la propuesta")}
                  items={about.paths.map((path, index) => [
                    t`Ruta ${index + 1}`,
                    path,
                  ])}
                />
              ) : null}
            </Notice>
          )}

          <Section
            id="review-evidence"
            title={t("En qué se apoya")}
            action={
              sourceId ? (
                <Link href={`/sources/${sourceId}`}>
                  {t("Abrir la fuente")}
                </Link>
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
                      [t("Evidencia"), technical(entry.id)],
                      [t("Posición"), technical(entry.locator)],
                    ]}
                  />
                </article>
              ))
            ) : (
              <p className="muted">
                {sourceId
                  ? t(
                      "Procede de un documento subido. Ningún pasaje concreto está enlazado: abre la fuente para comprobarlo.",
                    )
                  : origin
                    ? t(
                        "Se apoya en lo que el agente registró en su sesión. No hay pasajes de documentos enlazados.",
                      )
                    : t(
                        "No hay pasajes enlazados. Quien la apruebe responde de comprobar de dónde sale.",
                      )}
              </p>
            )}
            {otherEvidence.length ? (
              <TechDetails
                summary={t`Evidencia citada sin texto disponible (${otherEvidence.length})`}
                items={otherEvidence.map((item, index) => {
                  const cited = evidence.find((entry) => entry.id === item);
                  const place = locatorText(cited?.locator);
                  return [
                    t`Evidencia ${index + 1}${place ? `, ${place.toLowerCase()}` : ""}`,
                    typeof cited?.excerptHash === "string"
                      ? t`${item} (huella ${cited.excerptHash})`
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
          <h2 id="review-decision">
            {pending ? t("Decisión") : t("Resultado")}
          </h2>
          <p className="review-progress">
            {review.status === "PENDING" && progress
              ? progress.remainingApprovals
                ? `${progress.remainingApprovals === 1 ? t("Falta") : t("Faltan")} ${quantity(progress.remainingApprovals, t("aprobación"), t("aprobaciones"))}`
                : t("Tiene las aprobaciones necesarias")
              : state.meaning}
          </p>
          {review.decision_reason &&
          !approvals.some(
            (approval) => approval.reason === review.decision_reason,
          ) ? (
            <p>
              <strong>{t("Motivo de la decisión:")}</strong>{" "}
              {decisionReason(review.decision_reason)}
            </p>
          ) : null}
          {review.decision_at ? (
            <p className="muted">
              {t("Decidida el ")}
              {dateTimeLabel(review.decision_at)}
            </p>
          ) : null}

          {own && review.status === "CHANGES_REQUESTED" ? (
            <Link
              className="button button-primary"
              href={`/reviews/${id}/correct`}
            >
              {t("Corregir y volver a enviar")}
            </Link>
          ) : null}

          <ul className="review-checks">
            <li>
              {t("Validación automática")}
              {issues.length ? (
                <Status tone="attention">
                  {quantity(issues.length, t("aviso"), t("avisos"))}
                </Status>
              ) : (
                <Status tone="ok">{t("Sin problemas")}</Status>
              )}
            </li>
            <li>
              {t("Contradicciones")}
              {contradictions.length ? (
                <Status tone="critical">
                  {quantity(
                    contradictions.length,
                    t("detectada"),
                    t("detectadas"),
                  )}
                </Status>
              ) : contradictionsChecked(impact) ? (
                <Status tone="quiet">{t("Ninguna registrada")}</Status>
              ) : (
                <Status tone="attention">{t("Sin comprobar")}</Status>
              )}
            </li>
            {probes.length ? (
              <li>
                {t("Comprobaciones")}
                <Status
                  tone={
                    failedProbes
                      ? "critical"
                      : passedProbes === probes.length
                        ? "ok"
                        : "attention"
                  }
                >
                  {passedProbes}
                  {t(" de ")}
                  {probes.length}
                  {t(" superadas")}
                </Status>
              </li>
            ) : null}
            {assuranceFindings.length ? (
              <li>
                {t("Controles de calidad")}
                <Status tone="attention">
                  {quantity(assuranceFindings.length, t("aviso"), t("avisos"))}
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
                {t("Motivo")}
                <input name="reason" required minLength={3} />
              </label>
              {own ? (
                <p className="muted">
                  {t(
                    "Es tuya: el equipo puede exigir que la apruebe otra persona.",
                  )}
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
                    {t("Aprobar y publicar")}
                  </button>
                  <p className="muted" id="approve-effect">
                    {approvalEffect(progress)}
                  </p>
                </>
              ) : (
                <p className="muted">
                  {t("Aprobar exige permiso de revisión sobre toda la base.")}
                </p>
              )}
              <div className="actions">
                <button name="decision" value="REQUEST_CHANGES">
                  {t("Solicitar cambios")}
                </button>
                <ConfirmSubmit
                  name="decision"
                  value="REJECT"
                  label={t("Rechazar")}
                  question={t(
                    "¿Rechazar la propuesta? Se cierra sin publicar y no se puede deshacer.",
                  )}
                  confirmLabel={t("Sí, rechazar")}
                />
              </div>
            </form>
          ) : pending ? (
            <p>{t("Esta sesión puede leer la revisión, pero no decidirla.")}</p>
          ) : null}

          <dl className="facts review-rule">
            <dt>{t("Aprobaciones")}</dt>
            <dd>
              {progress
                ? t`${Math.min(progress.count, progress.minimumApprovals)} de ${progress.minimumApprovals}`
                : t("No consta")}
            </dd>
            <dt>{t("Pueden aprobar")}</dt>
            <dd>{approvers(review.reviewPolicy) || t("No consta")}</dd>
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
                    {typeof approval.reviewerName === "string"
                      ? t`Aprobó ${approval.reviewerName}, con el rol`
                      : t("Aprobó alguien con el rol")}{" "}
                    {typeof role === "string"
                      ? roleLabel(role)
                      : t("sin indicar")}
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
              <div className="with-help">
                <h3>{t("Deshacer la publicación")}</h3>
                <Help about={t("deshacer la publicación")}>
                  {t(
                    "El historial se conserva y las demás propuestas no se tocan. Para volver a publicarlo hará falta otra propuesta.",
                  )}
                </Help>
              </div>
              <p className="muted">
                {t("Retira estos cambios con una versión nueva.")}
              </p>
              <input
                type="hidden"
                name="idempotencyKey"
                value={`web-rollback-${id}-${randomUUID()}`}
              />
              <label>
                {t("Motivo")}
                <input name="reason" required minLength={3} />
              </label>
              <button type="submit" className="button-danger">
                {t("Deshacer la publicación")}
              </button>
            </form>
          ) : null}
          {waiting ? (
            <p className="review-others">
              <Link href="/reviews?grupo=pendientes">
                {waiting === 1
                  ? t("Ver la otra propuesta pendiente")
                  : t`Ver las otras ${waiting} pendientes`}
              </Link>
            </p>
          ) : null}
        </aside>

        <ReviewDetails
          review={review}
          comment={pending && mayComment ? comment : undefined}
          impact={impact}
          validation={validation}
          manifest={manifest}
          rule={[
            [t("Ronda"), progress ? String(progress.reviewRound) : null],
            [
              t("Reglas"),
              progress
                ? progress.pinned
                  ? t("Fijadas al abrir la revisión")
                  : t("Las vigentes ahora")
                : null,
            ],
            [
              t("Roles"),
              asStrings(review.reviewPolicy?.allowedRoles).join(", "),
            ],
            [t("Capa de destino"), origin?.targetLayers.join(", ")],
            ...approvals.map((approval, index): [string, string | null] => [
              t`Persona que aprobó ${index + 1}`,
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
