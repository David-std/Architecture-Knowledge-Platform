import { NoAccess } from "../../components/if-may";
import { locale, t } from "../../../lib/i18n";
import { Field } from "../../components/field";
import { RawData } from "../../components/raw-data";
import { Fragment } from "react";
import Link from "next/link";
import { akpOptional } from "../../../lib/api";
import {
  AUDIT_ACTIONS,
  AUDIT_RESOURCES,
  auditAction,
  auditResource,
} from "../../../lib/audit";
import { dateTimeLabel } from "../../../lib/labels";
import { describeReview } from "../../../lib/review-title";
import {
  ACTION_INFO,
  DECISION_LABELS,
  type Decision,
} from "../../../lib/team-policies";
import { Empty, PageHeader } from "../../components/ui";
import { Facts } from "../../components/ui";
import { ItemRow } from "../item-row";

type AuditEvent = {
  id: string;
  actor_id: string | null;
  principal_id: string | null;
  action: string;
  resource_type: string | null;
  resource_id: string | null;
  metadata: Record<string, unknown> | null;
  trace_id: string | null;
  created_at: string;
  vault_id: string | null;
};

type Names = {
  memberships: Array<{ user_id: string; display_name: string }>;
  principals: Array<{ id: string; kind: string; display_name: string }>;
  vaults: Array<{ id: string; name: string }>;
};

const inUtc = (options: Intl.DateTimeFormatOptions) => {
  const format = new Intl.DateTimeFormat(locale(), {
    ...options,
    timeZone: "UTC",
  });
  return (value: string) => format.format(new Date(value));
};
const timeLabel = inUtc({ hour: "2-digit", minute: "2-digit" });
const longDay = inUtc({
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
});
const dayLabel = (value: string) => {
  const text = longDay(value);
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** The known choices plus the one in the address, so it is never hidden. */
const withCurrent = (
  known: Readonly<Record<string, string>>,
  current: string,
  label: string,
): Array<[string, string]> =>
  current && !Object.hasOwn(known, current)
    ? [...Object.entries(known), [current, label]]
    : Object.entries(known);

export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<{
    before?: string;
    action?: string;
    resourceType?: string;
  }>;
}) {
  const { before, action = "", resourceType = "" } = await searchParams;
  const page = before && /^\d+$/u.test(before) ? before : null;
  const listQuery = (from: string | null) =>
    new URLSearchParams({
      ...(action ? { action } : {}),
      ...(resourceType ? { resourceType } : {}),
      ...(from ? { before: from } : {}),
    }).toString();
  const filtered = Boolean(action || resourceType);
  const [result, names, reviews, home] = await Promise.all([
    akpOptional<{ events: AuditEvent[]; nextBefore: string | null }>(
      `/v1/audit-events?${listQuery(page)}&limit=100`,
    ),
    akpOptional<Names>("/v1/operator/team"),
    akpOptional<{
      reviews: Array<{ id: string; impact_manifest: Record<string, unknown> }>;
    }>("/v1/reviews"),
    akpOptional<{ activeSessions: Array<{ id: string; purpose: string }> }>(
      "/v1/operator/workspace-home",
    ),
  ]);

  const agent = (event: AuditEvent) =>
    names?.principals.find(
      (principal) =>
        principal.id === event.principal_id &&
        principal.kind === "AGENT_PROCESS",
    );
  const person = (id: unknown) =>
    names?.memberships.find((member) => member.user_id === id)?.display_name;
  const word = (event: AuditEvent, key: string) => {
    const value = event.metadata?.[key];
    return typeof value === "string" && value ? value : null;
  };
  /** What the event was about, by name, and the one datum that explains it. */
  const target = (
    event: AuditEvent,
  ): { name: string | null; more: string | null } => {
    const reason = word(event, "reason");
    const id = event.resource_id;
    switch (event.resource_type) {
      case "vault_member":
        return { name: person(id) ?? null, more: reason };
      case "principal":
        return {
          name:
            names?.principals.find((principal) => principal.id === id)
              ?.display_name ?? null,
          more: reason,
        };
      case "review": {
        const review = reviews?.reviews.find((entry) => entry.id === id);
        return {
          name: review ? describeReview(review).title : t("Ver la revisión"),
          more: reason,
        };
      }
      case "agent_session": {
        const other = person(
          event.metadata?.toUserId ?? event.metadata?.userId,
        );
        return {
          name:
            home?.activeSessions.find((session) => session.id === id)
              ?.purpose ?? t("Ver la sesión"),
          more:
            [
              word(event, "workKey"),
              other && event.metadata?.toUserId ? t`para ${other}` : other,
            ]
              .filter(Boolean)
              .join(", ") || reason,
        };
      }
      case "team_governance_policy": {
        const decision = word(event, "decision") as Decision | null;
        return {
          name: ACTION_INFO[word(event, "governedAction") ?? ""]?.label ?? null,
          more: decision
            ? t`Quedó en: ${DECISION_LABELS[decision] ?? decision}`
            : reason,
        };
      }
      case "ingest_job":
        return { name: t("Ver el procesamiento"), more: reason };
      case "vault":
        return {
          name: names?.vaults.find((vault) => vault.id === id)?.name ?? null,
          more: reason,
        };
      default:
        return { name: null, more: reason };
    }
  };

  const who = (event: AuditEvent): { name: string; more: string | null } => {
    const owner = person(event.actor_id);
    const process = agent(event)?.display_name;
    if (process)
      return {
        name: process,
        more: owner ? t`Agente de ${owner}` : t("Agente"),
      };
    if (owner) return { name: owner, more: null };
    return event.actor_id
      ? {
          name: t("Sin nombre visible"),
          more: t`Cuenta ${event.actor_id.slice(0, 8)}`,
        }
      : { name: t("El sistema"), more: null };
  };

  const events = result?.events ?? [];
  /**
   * The same action by the same person as one line, also when two of them
   * alternate, as an approval and its publication do.
   */
  const runsOf = (entries: readonly AuditEvent[]): AuditEvent[][] =>
    entries.reduce<AuditEvent[][]>((runs, event) => {
      const same = runs
        .slice(-3)
        .find(
          ([first]) =>
            first!.action === event.action &&
            first!.actor_id === event.actor_id &&
            first!.principal_id === event.principal_id &&
            first!.vault_id === event.vault_id,
        );
      if (same) same.push(event);
      else runs.push([event]);
      return runs;
    }, []);
  const days = events.reduce((groups, event) => {
    const day = dayLabel(event.created_at);
    groups.set(day, [...(groups.get(day) ?? []), event]);
    return groups;
  }, new Map<string, AuditEvent[]>());
  const several = new Set(events.map((event) => event.vault_id)).size > 1;

  return (
    <main className="admin-page">
      <PageHeader
        title={t("Auditoría")}
        help={t(
          "Quién hizo qué y cuándo, empezando por lo más reciente. Este registro no se puede editar desde la consola.",
        )}
      />
      {!result ? (
        <NoAccess scene="gate">
          {t("Aquí entra quien administra todo el espacio.")}
        </NoAccess>
      ) : (
        <div className="section audit">
          <form method="get" className="audit-filter">
            <Field label={t("Qué se hizo")}>
              <select name="action" defaultValue={action}>
                <option value="">{t("Cualquier acción")}</option>
                {withCurrent(AUDIT_ACTIONS, action, auditAction(action)).map(
                  ([code, label]) => (
                    <option key={code} value={code}>
                      {label}
                    </option>
                  ),
                )}
              </select>
            </Field>
            <Field label={t("Sobre qué")}>
              <select name="resourceType" defaultValue={resourceType}>
                <option value="">{t("Todo")}</option>
                {withCurrent(AUDIT_RESOURCES, resourceType, resourceType).map(
                  ([code, label]) => (
                    <option key={code} value={code}>
                      {label}
                    </option>
                  ),
                )}
              </select>
            </Field>
            <button type="submit">{t("Filtrar")}</button>
            {filtered || page ? (
              <Link href="/admin/audit">
                {filtered ? t("Quitar filtros") : t("Volver a lo último")}
              </Link>
            ) : null}
          </form>
          {events.length ? (
            <table className="data audit-log">
              <thead>
                <tr>
                  <th>{t("Hora (UTC)")}</th>
                  <th>{t("Qué se hizo")}</th>
                  <th>{t("Sobre")}</th>
                  <th>{t("Quién")}</th>
                  <th>
                    <span className="visually-hidden">{t("Acciones")}</span>
                  </th>
                </tr>
              </thead>
              {[...days].map(([day, entries]) => (
                <Fragment key={day}>
                  <tbody className="audit-day">
                    <tr>
                      <th colSpan={5} scope="rowgroup">
                        {day}
                      </th>
                    </tr>
                  </tbody>
                  {runsOf(entries).map((run) => {
                    const event = run[0]!;
                    const times = run.length;
                    const href = auditResource(
                      event.resource_type,
                      event.resource_id,
                    );
                    const title = auditAction(event.action);
                    const about = target(event);
                    const actor = who(event);
                    const base = names?.vaults.find(
                      (vault) => vault.id === event.vault_id,
                    )?.name;
                    return (
                      <ItemRow
                        key={event.id}
                        name={`${title}, ${timeLabel(event.created_at)}`}
                        toggle={t("Detalle")}
                        columns={5}
                        cells={
                          <>
                            <td data-label={t("Hora")} className="audit-time">
                              <time dateTime={event.created_at}>
                                {timeLabel(event.created_at)}
                              </time>
                            </td>
                            <td data-label={t("Qué")} className="item-name">
                              <strong>{title}</strong>
                              {times > 1 ? (
                                <small>
                                  {t`${times} veces, desde las ${timeLabel(run.at(-1)!.created_at)}`}
                                </small>
                              ) : null}
                            </td>
                            <td data-label={t("Sobre")}>
                              {times > 1 ? null : about.name && href ? (
                                <Link href={href}>{about.name}</Link>
                              ) : (
                                about.name
                              )}
                              {about.more && times === 1 ? (
                                <small>{about.more}</small>
                              ) : null}
                              {several && base ? <small>{base}</small> : null}
                            </td>
                            <td data-label={t("Quién")}>
                              {actor.name}
                              {actor.more ? <small>{actor.more}</small> : null}
                            </td>
                          </>
                        }
                      >
                        {times > 1 ? (
                          <ul className="links">
                            {run.map((each) => {
                              const link = auditResource(
                                each.resource_type,
                                each.resource_id,
                              );
                              const name =
                                target(each).name ?? each.resource_id ?? title;
                              return (
                                <li key={each.id}>
                                  {link ? (
                                    <Link href={link}>{name}</Link>
                                  ) : (
                                    <span>{name}</span>
                                  )}
                                  <time dateTime={each.created_at}>
                                    {timeLabel(each.created_at)}
                                  </time>
                                </li>
                              );
                            })}
                          </ul>
                        ) : (
                          <Facts
                            items={[
                              [t("Fecha"), dateTimeLabel(event.created_at)],
                              [t("Base"), base],
                              [t("Evento"), event.id],
                              [t("Acción"), event.action],
                              [t("Tipo de recurso"), event.resource_type],
                              [t("Recurso"), event.resource_id],
                              [t("Cuenta"), event.actor_id],
                              [t("Identidad"), event.principal_id],
                              [t("Traza"), event.trace_id],
                            ]}
                          />
                        )}
                        <RawData
                          name={t("Registro completo")}
                          file="evento.json"
                          value={JSON.stringify(
                            times > 1 ? run : event,
                            null,
                            2,
                          )}
                        />
                      </ItemRow>
                    );
                  })}
                </Fragment>
              ))}
            </table>
          ) : (
            <Empty>
              {filtered
                ? t("Ninguna acción cumple esos filtros.")
                : page
                  ? t("No hay acciones anteriores a esta.")
                  : t("Todavía no hay acciones registradas.")}
            </Empty>
          )}
          {result.nextBefore ? (
            <p className="page-more">
              <Link
                className="button"
                href={`/admin/audit?${listQuery(result.nextBefore)}`}
              >
                {t("Ver acciones anteriores")}
              </Link>
            </p>
          ) : null}
        </div>
      )}
    </main>
  );
}
