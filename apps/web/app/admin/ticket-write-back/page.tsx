import Link from "next/link";
import { akp } from "../../../lib/api";
import { dateTimeLabel } from "../../../lib/labels";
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
  Row,
  Rows,
  Section,
  Status,
  TechDetails,
} from "../../components/ui";
import { BaseSwitcher, NO_BASES } from "../base-switcher";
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

const ACTION_LABEL: Record<Intent["actionType"], string> = {
  COMMENT: "Comentar el traspaso",
  TRANSITION: "Pasar a en curso",
  CLOSE: "Cerrar ticket",
  CREATE_ISSUE: "Crear un ticket",
  REQUEST_REVIEWERS: "Pedir revisores en el pull request",
  MERGE_PULL_REQUEST: "Fusionar el pull request",
  CLOSE_PULL_REQUEST: "Cerrar el pull request sin fusionar",
};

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
      ? "Etiquetar el pull request como en curso"
      : "Etiquetar la incidencia como en curso";
  }
  if (intent.actionType === "CLOSE") {
    return pullRequest
      ? "Etiquetar el pull request como terminado (sin cerrarlo ni fusionarlo)"
      : "Cerrar la incidencia como completada";
  }
  return pullRequest
    ? "Comentar el traspaso en el pull request"
    : "Comentar el traspaso en la incidencia";
}

const DESCRIPTION =
  "Lo que AKP quiere escribir en Jira, Linear o GitHub: comentarios, cambios de estado y cierres.";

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
        <PageHeader title="Escritura en tickets" description={DESCRIPTION} />
        <Empty>{NO_BASES}</Empty>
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
        title="Escritura en tickets"
        description={DESCRIPTION}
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
                  ? `${pending.length} ${pending.length === 1 ? "espera" : "esperan"} tu decisión`
                  : "Nada espera tu decisión"}
              </Status>
            )}
          </>
        }
        actions={
          <Link
            className="button"
            href={`/admin/team-policies?vaultId=${selected.id}`}
          >
            Qué se permite sin preguntar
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
            Solo quien administra toda la base puede ver y decidir estas
            escrituras.
          </Empty>
          <TechDetails items={[["Respuesta", unavailable]]} />
        </>
      ) : (
        <>
          <Section
            id="ticket-pending"
            title="Pendientes de aprobación"
            description="Al aprobar, AKP vuelve a leer el ticket y solo escribe si no ha cambiado. Si cambió, lo anota como conflicto y no escribe."
          >
            {pending.length ? (
              <Rows>
                {pending.map((intent) => (
                  <Row
                    key={intent.id}
                    title={`${actionLabel(intent)}: ${ticketProvider(intent.provider)} ${intent.ticketKey}`}
                    summary={ticketReason(intent.reason)}
                    meta={[
                      `Pedida el ${dateTimeLabel(intent.createdAt)}`,
                      `${intent.evidenceRefs.length} ${intent.evidenceRefs.length === 1 ? "evidencia" : "evidencias"}`,
                    ]}
                    detail={
                      <PendingIntent intent={intent} vaultId={selected.id} />
                    }
                  />
                ))}
              </Rows>
            ) : (
              <Empty>
                No hay nada que aprobar. Cuando la política pida aprobación, la
                petición aparecerá aquí.
              </Empty>
            )}
          </Section>

          <Section id="ticket-history" title="Historial">
            {history.length ? (
              <Rows>
                {history.map((intent) => {
                  const [label, tone] = ticketStatus(intent.status);
                  return (
                    <Row
                      key={intent.id}
                      title={`${actionLabel(intent)}: ${ticketProvider(intent.provider)} ${intent.ticketKey}`}
                      status={<Status tone={tone}>{label}</Status>}
                      summary={ticketReason(intent.reason)}
                      meta={[
                        dateTimeLabel(intent.createdAt),
                        intent.executionMode === "DRY_RUN"
                          ? "Modo de prueba"
                          : null,
                      ]}
                      detail={<IntentDetails intent={intent} />}
                    />
                  );
                })}
              </Rows>
            ) : (
              <Empty>Todavía no se ha escrito en ningún ticket.</Empty>
            )}
          </Section>

          <Section id="ticket-limits" title="Límites que siempre se cumplen">
            <ul>
              <li>
                AKP solo escribe con un conector habilitado y una credencial de
                escritura propia.
              </li>
              <li>
                Un pull request solo se fusiona si GitHub confirma las
                comprobaciones y revisiones.
              </li>
              <li>AKP nunca sube código.</li>
            </ul>
          </Section>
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
    <>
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
      {reviewers?.length ? <p>Revisores: {reviewers.join(", ")}</p> : null}
      <form action={decideTicketWrite} className="form-line">
        <input type="hidden" name="intentId" value={intent.id} />
        <input type="hidden" name="vaultId" value={vaultId} />
        <label className="is-wide">
          Motivo de tu decisión
          <input name="reason" required maxLength={2000} />
        </label>
        <button
          type="submit"
          name="decision"
          value="APPROVE"
          className="button-primary"
        >
          Aprobar
        </button>
        <button type="submit" name="decision" value="REJECT">
          Rechazar
        </button>
      </form>
      <IntentDetails intent={intent} />
    </>
  );
}

function IntentDetails({ intent }: { intent: Intent }) {
  const request = intent.providerRequest;
  return (
    <TechDetails
      items={[
        ["Petición", intent.id],
        ["Agente", intent.agentPrincipalId],
        ["Commit esperado", intent.actionParameters.expectedHeadSha],
        ["Política aplicada", intent.policyDecision],
        ["Estado", intent.status],
        ["Modo", intent.executionMode],
        ["Resultado", intent.outcomeCode],
        [
          "Respuesta HTTP",
          intent.providerStatusCode ? String(intent.providerStatusCode) : null,
        ],
        [
          "Enviado a la herramienta",
          request ? `${String(request.method)} ${String(request.url)}` : null,
        ],
      ]}
    />
  );
}
