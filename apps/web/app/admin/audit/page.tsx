import Link from "next/link";
import { akpOptional } from "../../../lib/api";
import { auditAction, auditResource } from "../../../lib/audit";
import { dateTimeLabel } from "../../../lib/labels";
import {
  Empty,
  PageHeader,
  Row,
  Rows,
  Section,
  TechDetails,
} from "../../components/ui";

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

export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<{ before?: string }>;
}) {
  const { before } = await searchParams;
  const page = before && /^\d+$/u.test(before) ? before : null;
  const [result, names] = await Promise.all([
    akpOptional<{ events: AuditEvent[]; nextBefore: string | null }>(
      `/v1/audit-events?limit=100${page ? `&before=${page}` : ""}`,
    ),
    akpOptional<Names>("/v1/operator/team"),
  ]);

  const agent = (event: AuditEvent) =>
    names?.principals.find(
      (principal) =>
        principal.id === event.principal_id &&
        principal.kind === "AGENT_PROCESS",
    );
  const who = (event: AuditEvent) => {
    const person = names?.memberships.find(
      (member) => member.user_id === event.actor_id,
    )?.display_name;
    const process = agent(event)?.display_name;
    if (process)
      return person ? `${process}, agente de ${person}` : `${process} (agente)`;
    if (person) return person;
    return event.actor_id
      ? `Cuenta ${event.actor_id.slice(0, 8)}, sin nombre visible`
      : "El sistema";
  };
  const target = (event: AuditEvent) => {
    const name =
      event.resource_type === "vault_member"
        ? names?.memberships.find(
            (member) => member.user_id === event.resource_id,
          )?.display_name
        : event.resource_type === "principal"
          ? names?.principals.find(
              (principal) => principal.id === event.resource_id,
            )?.display_name
          : undefined;
    const reason = event.metadata?.reason;
    return [
      name ? `Afecta a ${name}` : null,
      typeof reason === "string" && reason ? `Motivo: ${reason}` : null,
    ]
      .filter(Boolean)
      .join(". ");
  };

  const events = result?.events ?? [];
  return (
    <main className="admin-page">
      <PageHeader
        title="Auditoría"
        description="Quién hizo qué y cuándo, empezando por lo más reciente. Este registro no se puede editar desde la consola."
      />
      {!result ? (
        <Empty>
          Solo quien administra todo el espacio puede ver la auditoría.
        </Empty>
      ) : (
        <Section
          id="audit-events"
          title={page ? "Acciones anteriores" : "Acciones recientes"}
          action={
            page ? <Link href="/admin/audit">Ver las últimas</Link> : null
          }
        >
          {events.length ? (
            <Rows>
              {events.map((event) => {
                const href = auditResource(
                  event.resource_type,
                  event.resource_id,
                );
                const title = auditAction(event.action);
                return (
                  <Row
                    key={event.id}
                    title={href ? <Link href={href}>{title}</Link> : title}
                    summary={target(event) || null}
                    meta={[
                      who(event),
                      dateTimeLabel(event.created_at),
                      names?.vaults.find((vault) => vault.id === event.vault_id)
                        ?.name,
                    ]}
                    detail={
                      <TechDetails
                        items={[
                          ["Evento", event.id],
                          ["Acción", event.action],
                          ["Tipo de recurso", event.resource_type],
                          ["Recurso", event.resource_id],
                          ["Cuenta", event.actor_id],
                          ["Identidad", event.principal_id],
                          ["Traza", event.trace_id],
                        ]}
                      >
                        <pre>{JSON.stringify(event, null, 2)}</pre>
                      </TechDetails>
                    }
                  />
                );
              })}
            </Rows>
          ) : (
            <Empty>
              {page
                ? "No hay acciones anteriores a esta."
                : "Todavía no hay acciones registradas."}
            </Empty>
          )}
          {result.nextBefore ? (
            <p className="page-more">
              <Link
                className="button"
                href={`/admin/audit?before=${result.nextBefore}`}
              >
                Ver acciones anteriores
              </Link>
            </p>
          ) : null}
        </Section>
      )}
    </main>
  );
}
