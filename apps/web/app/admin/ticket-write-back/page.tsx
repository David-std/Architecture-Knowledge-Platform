import { NoAccess } from "../../components/if-may";
import { NoBase } from "../../components/no-base";
import { localized, t } from "../../../lib/i18n";
import { Flow } from "../../components/flow";
import { Field } from "../../components/field";
import Link from "next/link";
import { akp, akpOptional, akpVaults } from "../../../lib/api";
import { toolOf, type ToolConnection } from "../../../lib/tools";
import { Scene } from "../../components/artwork-cover";
import { Drawer } from "../../components/drawer";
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
import { BaseSwitcher } from "../base-switcher";
import { Facts } from "../../components/ui";
import { ItemRow } from "../item-row";
import { decideTicketWrite, requestTicket } from "./actions";

type Vault = { id: string; space_id: string; vault_key: string; name: string };

/** Work of another tool that this base has read. */
type KnownTicket = {
  id: string;
  vault_id: string;
  provider: string;
  external_id: string;
  title: string | null;
  updated_at: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/iu;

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
  providerResponse?: Record<string, unknown> | null;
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
/** Where a request is for, by the name people know. */
function placeName(
  intent: Intent,
  connections: readonly ToolConnection[],
): string {
  const place = connections
    .flatMap(({ writing }) => writing?.targets ?? [])
    .find(({ id }) => id === intent.ticketKey);
  return `${ticketProvider(intent.provider)}, ${place?.name ?? intent.ticketKey}`;
}

/** The ticket a request created, and where to open it when that is known. */
function createdTicket(
  intent: Intent,
  connections: readonly ToolConnection[],
): { name: string; href: string | null } | null {
  const { createdIssueKey, createdObjectId } = intent.providerResponse ?? {};
  const name = createdIssueKey ?? createdObjectId;
  if (typeof name !== "string") return null;
  const [repository, number] = name.split("#");
  if (intent.provider === "github")
    return {
      name: number ? `#${number}` : name,
      href: number ? `https://github.com/${repository}/issues/${number}` : null,
    };
  const site = connections.find(
    ({ provider, writing }) =>
      provider === "jira" &&
      writing?.targets.some(({ id }) => id === intent.ticketKey),
  )?.site;
  return {
    name,
    href:
      intent.provider === "jira" && site
        ? `https://${site}/browse/${encodeURIComponent(name)}`
        : null,
  };
}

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
    "Los tickets que esta base conoce de GitHub, Linear o Jira, y lo que el equipo escribe en ellos.",
  );

export default async function TicketWriteBackPage({
  searchParams,
}: {
  searchParams: Promise<{ vaultId?: string; result?: string }>;
}) {
  const query = await searchParams;
  const vaultResponse = await akpVaults<Vault>();
  const selected =
    vaultResponse.vaults.find((vault) => vault.id === query.vaultId) ??
    vaultResponse.vaults[0];
  if (!selected) {
    return (
      <main className="admin-page">
        <PageHeader title={t("Tickets")} help={DESCRIPTION()} />
        <NoBase scene="counter" />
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

  const [home, tools] = await Promise.all([
    akpOptional<{
      workItems: KnownTicket[];
      pullRequests: KnownTicket[];
      activeSessions: Array<{ id: string; vault_id?: string; purpose: string }>;
    }>("/v1/operator/workspace-home"),
    akpOptional<{ connections: ToolConnection[] }>(
      `/v1/tool-connections?${scope}`,
    ),
  ]);
  const known = [...(home?.workItems ?? []), ...(home?.pullRequests ?? [])]
    .filter(
      ({ provider, vault_id }) =>
        vault_id === selected.id && Boolean(toolOf(provider)),
    )
    .sort((left, right) => right.updated_at.localeCompare(left.updated_at));
  const connected = (tools?.connections ?? []).filter(
    (connection) => connection.connected,
  );
  const places = connected
    .filter(({ writing }) => writing?.enabled)
    .flatMap(({ id, provider, writing }) =>
      (writing?.targets ?? []).map((place) => ({
        value: `${id} ${place.id}`,
        name: `${toolOf(provider)?.name}, ${place.name}`,
      })),
    );
  const sessions = (home?.activeSessions ?? []).filter(
    ({ vault_id }) => !vault_id || vault_id === selected.id,
  );
  const result = query.result ? ticketResult(query.result) : null;
  const history = recent.filter(
    (intent) => intent.status !== "PENDING_APPROVAL",
  );

  return (
    <main className="admin-page">
      <PageHeader
        title={t("Tickets")}
        help={DESCRIPTION()}
        state={
          <>
            {" "}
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
          <>
            <BaseSwitcher
              bases={vaultResponse.vaults}
              selected={selected}
              path="/admin/ticket-write-back"
            />
            <Link
              className="button button-quiet"
              href={`/admin/team-policies?vaultId=${selected.id}`}
            >
              {t("Qué se permite sin preguntar")}
            </Link>
            {places.length && sessions.length ? (
              <Drawer
                label={t("Crear un ticket")}
                icon="add"
                className="button button-primary"
              >
                <form action={requestTicket} className="work-form">
                  <input type="hidden" name="vaultId" value={selected.id} />
                  <Field label={t("Dónde")}>
                    <select name="place" required>
                      {places.map(({ value, name }) => (
                        <option key={value} value={value}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field
                    label={t("Sesión de trabajo")}
                    help={t("Ahí queda anotado quién lo pidió y para qué.")}
                  >
                    <select name="sessionId" required>
                      {sessions.map(({ id, purpose }) => (
                        <option key={id} value={id}>
                          {purpose}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label={t("Título")}>
                    <input name="title" required maxLength={400} />
                  </Field>
                  <Field label={t("Descripción")}>
                    <textarea name="body" maxLength={12000} rows={6} />
                  </Field>
                  <button type="submit" className="button-primary">
                    {t("Crear un ticket")}
                  </button>
                </form>
              </Drawer>
            ) : null}
          </>
        }
      />
      {result ? (
        <Notice tone={result.ok ? "ok" : "critical"} role="status">
          <p>{result.text}</p>
        </Notice>
      ) : null}
      {unavailable ? (
        <NoAccess scene="counter">
          {t("Aquí entra quien administra la base.")}
        </NoAccess>
      ) : (
        <>
          {pending.length ? null : (
            <section className="tickets-lead" aria-labelledby="tickets-lead">
              <Scene name="counter" />
              <div>
                <div>
                  <h2 id="tickets-lead">
                    {connected.length
                      ? connected.length === 1
                        ? t`Conectada con ${toolOf(connected[0]!.provider)?.name}`
                        : t`${connected.length} herramientas conectadas`
                      : t("Trae los tickets del equipo")}
                  </h2>
                  <p className="muted">
                    {connected.length
                      ? places.length
                        ? t("AKP los lee y puede escribir en ellos.")
                        : t(
                            "AKP los lee. Para crear o comentar, permite que escriba.",
                          )
                      : t(
                          "Conecta GitHub, Linear o Jira: se verán aquí y en las búsquedas.",
                        )}
                  </p>
                </div>
                <Link
                  className={connected.length ? "button" : "button-primary"}
                  href={`/admin/connectors?vaultId=${selected.id}`}
                >
                  {connected.length
                    ? t("Ver las conexiones")
                    : t("Conectar una herramienta")}
                </Link>
              </div>
            </section>
          )}
          <Section
            id="ticket-pending"
            title={t("Pendientes de aprobación")}
            help={t(
              "Al aprobar, AKP vuelve a leer el ticket y solo escribe si no ha cambiado. Si cambió, lo anota como conflicto.",
            )}
          >
            {pending.length ? (
              <>
                <Flow
                  label={t("Qué recorre una escritura")}
                  steps={[
                    { icon: "agent", name: t("Un agente la pide") },
                    { icon: "policy", name: t("La política decide") },
                    {
                      icon: "review",
                      name: t("Una persona aprueba"),
                      note: pending.length
                        ? t`${pending.length} esperan`
                        : null,
                      stopped: pending.length > 0,
                    },
                    { icon: "ticket", name: t("AKP la escribe") },
                  ]}
                />
                {pending.map((intent) => (
                  <PendingIntent
                    key={intent.id}
                    intent={intent}
                    vaultId={selected.id}
                    place={placeName(intent, connected)}
                  />
                ))}
              </>
            ) : (
              <Empty>{t("No hay nada que aprobar.")}</Empty>
            )}
          </Section>
          {known.length ? (
            <Section
              id="ticket-known"
              title={t`Los que conoce esta base (${known.length})`}
            >
              <table className="data">
                <thead>
                  <tr>
                    <th>{t("Ticket")}</th>
                    <th>{t("Herramienta")}</th>
                    <th className="is-number">{t("Actualizado")}</th>
                  </tr>
                </thead>
                {known.map((ticket) => (
                  <tbody key={ticket.id} className="item">
                    <tr>
                      <td className="item-name">
                        <strong>
                          <Link href={`/work/${ticket.id}`}>
                            {ticket.title?.trim() || ticket.external_id}
                          </Link>
                        </strong>
                        {UUID.test(ticket.external_id) ? null : (
                          <small>{ticket.external_id}</small>
                        )}
                      </td>
                      <td data-label={t("Herramienta")}>
                        {ticketProvider(ticket.provider)}
                      </td>
                      <td data-label={t("Hace")} className="is-number">
                        {relativeTime(ticket.updated_at)}
                      </td>
                    </tr>
                  </tbody>
                ))}
              </table>
            </Section>
          ) : null}
          <Section id="ticket-history" title={t("Historial")}>
            {history.length ? (
              <table className="data">
                <thead>
                  <tr>
                    <th>{t("Qué y dónde")}</th>
                    <th>{t("Resultado")}</th>
                    <th className="is-number">{t("Pedida hace")}</th>
                    <th>
                      <span className="visually-hidden">{t("Acciones")}</span>
                    </th>
                  </tr>
                </thead>
                {history.map((intent) => {
                  const [label, tone] = ticketStatus(intent.status);
                  const { title } = intent.actionParameters;
                  const created = createdTicket(intent, connected);
                  return (
                    <ItemRow
                      key={intent.id}
                      name={title ?? placeName(intent, connected)}
                      toggle={t("Detalle")}
                      columns={4}
                      cells={
                        <>
                          <td className="item-name">
                            <strong>{title ?? actionLabel(intent)}</strong>
                            <small>
                              {title ? `${actionLabel(intent)}. ` : null}
                              {placeName(intent, connected)}
                            </small>
                          </td>
                          <td data-label={t("Resultado")}>
                            <Status tone={tone}>{label}</Status>
                            {created ? (
                              <small>
                                {created.href ? (
                                  <a
                                    href={created.href}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                  >
                                    {created.name}
                                  </a>
                                ) : (
                                  created.name
                                )}
                              </small>
                            ) : null}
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
                        {t(". Pedida el")} {dateTimeLabel(intent.createdAt)}.
                      </p>
                      <Facts items={intentFacts(intent)} />
                    </ItemRow>
                  );
                })}
              </table>
            ) : (
              <Empty>{t("Todavía no se ha escrito en ningún ticket.")}</Empty>
            )}
          </Section>
        </>
      )}
    </main>
  );
}

function PendingIntent({
  intent,
  vaultId,
  place,
}: {
  place: string;
  intent: Intent;
  vaultId: string;
}) {
  const { title, body, reviewers } = intent.actionParameters;
  return (
    <article className="setting intent">
      <div>
        <h3>
          {actionLabel(intent)}: {place}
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
