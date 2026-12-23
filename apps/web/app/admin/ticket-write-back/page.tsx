import { localized, t } from "../../../lib/i18n";
import { Flow } from "../../components/flow";
import { Field } from "../../components/field";
import Link from "next/link";
import { akp } from "../../../lib/api";
import { dateTimeLabel, relativeTime } from "../../../lib/labels";
import {
  ticketProvider,
  ticketReason,
  ticketResult,
  ticketStatus,
} from "../../../lib/tickets";
import {
  Empty,
  Notice,
  PageHeader,
  Section,
  Status,
  TechDetails,
} from "../../components/ui";
import { BaseSwitcher, NO_BASES } from "../base-switcher";
import { Facts } from "../../components/ui";
import { ItemRow } from "../item-row";
import { decideTicketWrite } from "./actions";

type Vault = { id: string; space_id: string; vault_key: string; name: string };

type Intent = {
  id: string;
  provider: string;
  ticketKey: string;
  actionType:
    | "COMMENT"
    | "TRANSITION"
    | "CLOSE"
    | "CREATE_ISSUE"
    | "REQUEST_REVIEWERS"
    | "MERGE_PULL_REQUEST"
    | "CLOSE_PULL_REQUEST";
  actionParameters: {
    title?: string;
    body?: string;
    reviewers?: string[];
    expectedHeadSha?: string | null;
  };
  reason: string;
  status: string;
  policyDecision: string;
  commentBody: string | null;
  agentPrincipalId: string | null;
  executionMode: string | null;
  outcomeCode: string | null;
  observed: Record<string, unknown> | null;
  providerRequest: Record<string, unknown> | null;
  providerStatusCode: number | null;
  evidenceRefs: unknown[];
  createdAt: string;
};

const ACTION_LABEL: Record<Intent["actionType"], string> = localized(() => ({
  COMMENT: t("Comentar el traspaso"),
  TRANSITION: t("Pasar a en curso"),
  CLOSE: t("Cerrar ticket"),
  CREATE_ISSUE: t("Crear un ticket"),
  REQUEST_REVIEWERS: t("Pedir revisores en el pull request"),
  MERGE_PULL_REQUEST: t("Fusionar el pull request"),
  CLOSE_PULL_REQUEST: t("Cerrar el pull request sin fusionar"),
}));

/**
 * What an intent does on its provider. GitHub has no workflow states: AKP
 * marks its work with labels, and a verified completion closes an issue but
 * only relabels a pull request.
 */
function actionLabel(intent: Intent): string {
  if (
    intent.provider !== "github" ||
    !["COMMENT", "TRANSITION", "CLOSE"].includes(intent.actionType)
  )
    return ACTION_LABEL[intent.actionType];
  const pullRequest = intent.observed?.kind === "PULL_REQUEST";
  if (intent.actionType === "TRANSITION") {
    return pullRequest
      ? t("Etiquetar el pull request como en curso")
      : t("Etiquetar la incidencia como en curso");
  }
  if (intent.actionType === "CLOSE") {
    return pullRequest
      ? t(
          "Etiquetar el pull request como terminado (sin cerrarlo ni fusionarlo)",
        )
      : t("Cerrar la incidencia como completada");
  }
  return pullRequest
    ? t("Comentar el traspaso en el pull request")
    : t("Comentar el traspaso en la incidencia");
}

const DESCRIPTION = () =>
  t(
    "Lo que AKP quiere escribir en Jira, Linear o GitHub: comentarios, cambios de estado y cierres.",
  );

export default async function TicketWriteBackPage({
  searchParams,
}: {
  searchParams: Promise<{ vaultId?: string; result?: string }>;
}) {
  const query = await searchParams;
  const vaultResponse = await akp<{ vaults: Vault[] }>("/v1/vaults");
  const selected =
    vaultResponse.vaults.find((vault) => vault.id === query.vaultId) ??
    vaultResponse.vaults[0];
  if (!selected) {
    return (
      <main className="admin-page">
        <PageHeader title={t("Escritura en tickets")} help={DESCRIPTION()} />
        <Empty>{NO_BASES()}</Empty>
      </main>
    );
  }
  const scope = `spaceId=${encodeURIComponent(selected.space_id)}&vaultId=${encodeURIComponent(selected.id)}`;
  let pending: Intent[] = [];
  let recent: Intent[] = [];
  let unavailable: string | null = null;
  try {
    [pending, recent] = await Promise.all([
      akp<{ intents: Intent[] }>(
        `/v1/ticket-write-back/intents?${scope}&status=PENDING_APPROVAL`,
      ).then((body) => body.intents),
      akp<{ intents: Intent[] }>(
        `/v1/ticket-write-back/intents?${scope}&limit=50`,
      ).then((body) => body.intents),
    ]);
  } catch (error) {
    unavailable = error instanceof Error ? error.message : "REQUEST_FAILED";
  }

  const result = query.result ? ticketResult(query.result) : null;
  const history = recent.filter(
    (intent) => intent.status !== "PENDING_APPROVAL",
  );

  return (
    <main className="admin-page">
      <PageHeader
        title={t("Escritura en tickets")}
        help={DESCRIPTION()}
        state={
          <>
            <BaseSwitcher
              bases={vaultResponse.vaults}
              selected={selected}
              path="/admin/ticket-write-back"
            />
            {unavailable ? null : (
              <Status tone={pending.length ? "attention" : "ok"}>
                {pending.length
                  ? t`${pending.length} ${pending.length === 1 ? t("espera") : t("esperan")} tu decisión`
                  : t("Nada espera tu decisión")}
              </Status>
            )}
          </>
        }
        actions={
          <Link
            className="button"
            href={`/admin/team-policies?vaultId=${selected.id}`}
          >
            {t("Qué se permite sin preguntar")}
          </Link>
        }
      />
      {result ? (
        <Notice tone={result.ok ? "ok" : "critical"} role="status">
          <p>{result.text}</p>
        </Notice>
      ) : null}
      {unavailable ? (
        <>
          <Empty>
            {t(
              "Solo quien administra toda la base puede ver y decidir estas escrituras.",
            )}
          </Empty>
          <TechDetails items={[[t("Respuesta"), unavailable]]} />
        </>
      ) : (
        <>
          <Flow
            label={t("Qué recorre una escritura")}
            steps={[
              { icon: "agent", name: t("Un agente la pide") },
              { icon: "policy", name: t("La política decide") },
              {
                icon: "review",
                name: t("Una persona aprueba"),
                note: pending.length ? t`${pending.length} esperan` : null,
                stopped: pending.length > 0,
              },
              { icon: "ticket", name: t("AKP la escribe") },
            ]}
          />
          <div className="columns">
            <div>
              <Section
                id="ticket-pending"
                title={t("Pendientes de aprobación")}
              >
                {pending.length ? (
                  pending.map((intent) => (
                    <PendingIntent
                      key={intent.id}
                      intent={intent}
                      vaultId={selected.id}
                    />
                  ))
                ) : (
                  <Empty>{t("No hay nada que aprobar.")}</Empty>
                )}
              </Section>
              <Section id="ticket-history" title={t("Historial")}>
                {history.length ? (
                  <table className="data">
                    <thead>
                      <tr>
                        <th>{t("Qué y dónde")}</th>
                        <th>{t("Resultado")}</th>
                        <th className="is-number">{t("Pedida hace")}</th>
                        <th>
                          <span className="visually-hidden">
                            {t("Acciones")}
                          </span>
                        </th>
                      </tr>
                    </thead>
                    {history.map((intent) => {
                      const [label, tone] = ticketStatus(intent.status);
                      return (
                        <ItemRow
                          key={intent.id}
                          name={`${intent.provider} ${intent.ticketKey}`}
                          toggle={t("Detalle")}
                          columns={4}
                          cells={
                            <>
                              <td className="item-name">
                                <strong>{actionLabel(intent)}</strong>
                                <small>
                                  {ticketProvider(intent.provider)}{" "}
                                  {intent.ticketKey}
                                </small>
                              </td>
                              <td data-label={t("Resultado")}>
                                <Status tone={tone}>{label}</Status>
                                {intent.executionMode === "DRY_RUN" ? (
                                  <small>{t("Modo de prueba")}</small>
                                ) : null}
                              </td>
                              <td data-label={t("Hace")} className="is-number">
                                {relativeTime(intent.createdAt)}
                              </td>
                            </>
                          }
                        >
                          <p>
                            {ticketReason(intent.reason)}
                            {t(". Pedida el")} {dateTimeLabel(intent.createdAt)}
                            .
                          </p>
                          <Facts items={intentFacts(intent)} />
                        </ItemRow>
                      );
                    })}
                  </table>
                ) : (
                  <Empty>
                    {t("Todavía no se ha escrito en ningún ticket.")}
                  </Empty>
                )}
              </Section>
            </div>
            <aside className="page-aside" aria-labelledby="ticket-limits">
              <h2 id="ticket-limits">{t("Qué pasa al aprobar")}</h2>
              <p>
                {t(
                  "AKP vuelve a leer el ticket y solo escribe si no ha cambiado. Si cambió, lo anota como conflicto y no escribe.",
                )}
              </p>
              <h2>{t("Límites que siempre se cumplen")}</h2>
              <ul>
                <li>
                  {t(
                    "AKP solo escribe con un conector habilitado y una credencial de escritura propia.",
                  )}
                </li>
                <li>
                  {t(
                    "Un pull request solo se fusiona si GitHub confirma las comprobaciones y revisiones.",
                  )}
                </li>
                <li>{t("AKP nunca sube código.")}</li>
              </ul>
            </aside>
          </div>
        </>
      )}
    </main>
  );
}

function PendingIntent({
  intent,
  vaultId,
}: {
  intent: Intent;
  vaultId: string;
}) {
  const { title, body, reviewers } = intent.actionParameters;
  return (
    <article className="setting intent">
      <div>
        <h3>
          {actionLabel(intent)}: {ticketProvider(intent.provider)}{" "}
          {intent.ticketKey}
        </h3>
        <p className="muted">
          {ticketReason(intent.reason)}
          {t(". Pedida el")} {dateTimeLabel(intent.createdAt)}
          {t(", con ")}
          {intent.evidenceRefs.length}{" "}
          {intent.evidenceRefs.length === 1 ? t("evidencia") : t("evidencias")}.
        </p>
        {intent.commentBody ? (
          <pre className="is-wrapped">{intent.commentBody}</pre>
        ) : null}
        {title ? (
          <pre className="is-wrapped">
            {title}
            {"\n\n"}
            {body}
          </pre>
        ) : null}
        {reviewers?.length ? (
          <p>
            {t("Revisores: ")}
            {reviewers.join(", ")}
          </p>
        ) : null}
        <TechDetails items={intentFacts(intent)} />
      </div>
      <form action={decideTicketWrite} className="intent-decision">
        <input type="hidden" name="intentId" value={intent.id} />
        <input type="hidden" name="vaultId" value={vaultId} />
        <Field label={t("Motivo de tu decisión")}>
          <textarea name="reason" required maxLength={2000} rows={3} />
        </Field>
        <div className="actions">
          <button
            type="submit"
            name="decision"
            value="APPROVE"
            className="button-primary"
          >
            {t("Aprobar")}
          </button>
          <button type="submit" name="decision" value="REJECT">
            {t("Rechazar")}
          </button>
        </div>
      </form>
    </article>
  );
}

function intentFacts(
  intent: Intent,
): Array<[label: string, value: string | null | undefined]> {
  const request = intent.providerRequest;
  return [
    [t("Petición"), intent.id],
    [t("Agente"), intent.agentPrincipalId],
    [t("Commit esperado"), intent.actionParameters.expectedHeadSha],
    [t("Política aplicada"), intent.policyDecision],
    [t("Estado"), intent.status],
    [t("Modo"), intent.executionMode],
    [t("Resultado"), intent.outcomeCode],
    [
      t("Respuesta HTTP"),
      intent.providerStatusCode ? String(intent.providerStatusCode) : null,
    ],
    [
      t("Enviado a la herramienta"),
      request ? `${String(request.method)} ${String(request.url)}` : null,
    ],
  ];
}
