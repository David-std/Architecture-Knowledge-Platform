import type { ReactNode } from "react";
import Link from "next/link";
import { Icon, type IconName } from "../../components/icon";
import {
  Notice,
  PageHeader,
  Status,
  TechDetails,
  type Tone,
} from "../../components/ui";
import { akp } from "../../../lib/api";
import { describeFinding } from "../../../lib/findings";
import { jobState, waitsForPerson } from "../../../lib/job-state";
import { codeLabel, dateTimeLabel, relativeTime } from "../../../lib/labels";

interface HealthResponse {
  status: string;
  services: {
    database?: { ok?: boolean };
    rawStore?: { ok?: boolean; status?: number | null };
    extractor?: { ok?: boolean; status?: number | null };
  };
  providers?: {
    capabilities?: Array<Record<string, unknown>>;
    adapters?: Array<{
      adapter?: string;
      status?: string;
      reason?: string | null;
      local?: boolean;
      ocr?: boolean;
      transcription?: boolean;
    }>;
    routing?: Record<string, unknown>;
  } | null;
  observability?: {
    enabled?: boolean;
    started?: boolean;
    serviceName?: string | null;
    tracesExporter?: string;
    metricsExporter?: string;
    endpointConfigured?: boolean;
    protocol?: string;
    w3cTraceContext?: boolean;
    logs?: string;
    lastError?: string | null;
  };
  indexes: Array<{
    vault_id: string;
    corpus_revision?: string | null;
    lexical_revision?: string | null;
    vector_revision?: string | null;
    graph_revision?: string | null;
    context_pack_revision?: string | null;
    status?: string;
    warnings?: string[];
    retrieval_configuration_version?: string;
  }>;
  outbox: Array<{ status: string; count: number }>;
  stuckJobs: Array<{
    id: string;
    vault_id: string;
    state: string;
    attempts: number;
    max_attempts: number;
    lease_owner?: string | null;
    lease_expires_at?: string | null;
    next_attempt_at?: string | null;
    updated_at?: string;
    error?: unknown;
  }>;
  assurance: {
    runs: Array<{
      id: string;
      vault_id: string;
      trigger: string;
      detectors: string[];
      status: string;
      attempts: number;
      max_attempts: number;
      created_at: string;
      completed_at?: string | null;
      result_summary?: Record<string, unknown>;
    }>;
    openFindings: Array<{
      id: string;
      run_id: string;
      vault_id: string;
      detector: string;
      detector_version: string;
      severity: string;
      category: string;
      scope_id: string;
      target_ids: string[];
      evidence_ids: string[];
      support_set_ids: string[];
      code: string;
      summary: string;
      status: string;
      proposed_action?: string | null;
      first_seen_at: string;
      last_seen_at: string;
    }>;
  };
  connectors: Array<{
    id: string;
    vault_id: string;
    connector_key: string;
    source_system: string;
    state: string;
    descriptor: Record<string, unknown>;
    last_event_at?: string | null;
    applied_sequence: number | string;
    pending_events: number;
    gap_events: number;
    uncertain_acl_objects: number;
    tombstones: number;
  }>;
  providerActivation?: {
    api: {
      since: string;
      counters: Array<{
        capability: string;
        provider: string;
        outcome: string;
        count: number;
      }>;
    };
    extraction: null | Array<{
      media_type: string | null;
      provider: string | null;
      attempts: number;
      succeeded: number;
      failed: number;
      fallback: number;
      ocr_requested: number;
    }>;
  };
}

/** Indexes that differ from the approved documents, by what they are for. */
function behind(index: HealthResponse["indexes"][number]): string[] {
  const tracked = [
    ["palabras", index.lexical_revision],
    ["significado", index.vector_revision],
    ["relaciones", index.graph_revision],
    ["contexto para agentes", index.context_pack_revision],
  ] as const;
  return tracked
    .filter(
      ([, revision]) =>
        revision && index.corpus_revision && revision !== index.corpus_revision,
    )
    .map(([name]) => name);
}

const ADAPTER_STATUS: Record<string, [string, Tone]> = {
  CONFIGURED: ["Disponible", "ok"],
  CAPABILITY_NOT_CONFIGURED: ["Sin configurar", "quiet"],
  DEGRADED: ["Con fallos", "attention"],
  UNAVAILABLE: ["No disponible", "quiet"],
  DISABLED: ["Apagado", "quiet"],
};

/** Something to resolve, whatever part of the system it comes from. */
type Item = {
  key: string;
  icon: IconName;
  title: string;
  status: ReactNode;
  summary: string | null;
  meta: string[];
  href?: string;
  action?: string;
};

const count = (total: number, one: string, many: string) =>
  `${total} ${total === 1 ? one : many}`;

export default async function HealthPage() {
  const [health, errors, registry] = await Promise.all([
    akp<HealthResponse>("/v1/operator/health"),
    akp<Record<string, unknown>>("/v1/error-book"),
    akp<{ vaults: Array<{ id: string; name: string }> }>("/v1/vaults"),
  ]);
  const baseName = (id: string) =>
    registry.vaults.find((vault) => vault.id === id)?.name ??
    `Base ${id.slice(0, 8)}`;
  const queued = (status: string) =>
    Number(health.outbox.find((entry) => entry.status === status)?.count ?? 0);
  const quarantined = queued("QUARANTINED");
  const retrying = queued("RETRY");
  const services = [
    {
      name: "Base de datos",
      ok: health.services.database?.ok,
      impact: "Sin ella no se puede consultar ni guardar nada.",
      code: null,
    },
    {
      name: "Almacén de originales",
      ok: health.services.rawStore?.ok,
      impact: "Sin él no se pueden subir archivos ni abrir los originales.",
      code: health.services.rawStore?.status,
    },
    {
      name: "Lector de documentos",
      ok: health.services.extractor?.ok,
      impact:
        "Sin él los archivos nuevos se quedan en cola; lo ya incorporado se sigue pudiendo consultar.",
      code: health.services.extractor?.status,
    },
  ];
  const down = services.filter((service) => !service.ok);
  const waiting = health.stuckJobs.filter((job) => waitsForPerson(job.state));
  const stuck = health.stuckJobs.filter((job) => !waitsForPerson(job.state));
  const outdated = health.indexes.filter(
    (index) => behind(index).length || index.status !== "CONSISTENT",
  );
  const connectors = health.connectors.filter(
    (connector) =>
      connector.state !== "ACTIVE" ||
      Number(connector.pending_events) > 0 ||
      Number(connector.gap_events) > 0 ||
      Number(connector.uncertain_acl_objects) > 0,
  );
  const serious = health.assurance.openFindings.filter((finding) =>
    ["CRITICAL", "HIGH"].includes(finding.severity),
  );
  // One row per problem and base, however many documents it touches.
  const problemKey = (finding: (typeof serious)[number]) =>
    `${finding.vault_id} ${finding.code}`;
  const urgent = serious.filter(
    (finding, position) =>
      serious.findIndex(
        (other) => problemKey(other) === problemKey(finding),
      ) === position,
  );
  const cases = (finding: (typeof serious)[number]) =>
    serious.filter((other) => problemKey(other) === problemKey(finding)).length;
  const problems =
    down.length +
    stuck.length +
    outdated.length +
    connectors.length +
    (quarantined ? 1 : 0);
  const adapters = health.providers?.adapters ?? [];
  const attention: Item[] = [
    ...down.map((service): Item => ({
      key: service.name,
      icon: "health",
      title: `${service.name}: no responde`,
      status: <Status tone="critical">Interrumpido</Status>,
      summary: service.impact,
      meta: service.code ? [`Respuesta HTTP ${service.code}`] : [],
    })),
    ...outdated.map((index): Item => ({
      key: index.vault_id,
      icon: "base",
      title: `${baseName(index.vault_id)}: búsqueda desactualizada`,
      status: <Status tone="attention">Desactualizada</Status>,
      summary: behind(index).length
        ? `Los últimos cambios aprobados aún no están en la búsqueda por ${behind(index).join(", ")}.`
        : "El último indexado no terminó bien.",
      meta: [],
      href: `/knowledge-bases/${index.vault_id}`,
      action: "Ver la base",
    })),
    ...stuck.map((job): Item => {
      const state = jobState(job.state);
      return {
        key: job.id,
        icon: "processing",
        title: `Un documento no avanza en ${baseName(job.vault_id)}`,
        status: <Status tone={state.tone}>{state.label}</Status>,
        summary: null,
        meta: [
          `Intento ${job.attempts} de ${job.max_attempts}.`,
          `Última señal el ${dateTimeLabel(job.updated_at)}.`,
        ],
        href: `/jobs/${job.id}`,
        action: "Ver qué pasó",
      };
    }),
    ...connectors.map((connector): Item => ({
      key: connector.id,
      icon: "connector",
      title: `Conector ${connector.connector_key}`,
      status: <Status tone="attention">Con avisos</Status>,
      summary: `${
        [
          Number(connector.pending_events)
            ? `${count(Number(connector.pending_events), "cambio", "cambios")} sin aplicar`
            : null,
          Number(connector.gap_events)
            ? `${count(Number(connector.gap_events), "aviso perdido", "avisos perdidos")}`
            : null,
          Number(connector.uncertain_acl_objects)
            ? `${count(Number(connector.uncertain_acl_objects), "elemento oculto", "elementos ocultos")} por permisos dudosos`
            : null,
        ]
          .filter(Boolean)
          .join(", ") || "No está activo"
      }.`,
      meta: [
        connector.last_event_at
          ? `Último cambio aplicado el ${dateTimeLabel(connector.last_event_at)}.`
          : "Todavía no ha aplicado ningún cambio.",
      ],
      href: `/admin/connectors?vaultId=${connector.vault_id}&ver=${connector.id}`,
      action: "Ver conector",
    })),
    ...(quarantined
      ? [
          {
            key: "quarantined",
            icon: "alert" as const,
            title: count(
              quarantined,
              "tarea interna apartada",
              "tareas internas apartadas",
            ),
            status: <Status tone="critical">Apartada</Status>,
            summary:
              "Agotó sus reintentos. Quien opera el servidor debe revisarla.",
            meta: [],
          },
        ]
      : []),
  ];
  const [first, ...others] = attention;
  const rest: Item[] = [
    ...others,
    ...(waiting.length
      ? [
          {
            key: "waiting",
            icon: "review" as const,
            title: count(
              waiting.length,
              "documento espera revisión",
              "documentos esperan revisión",
            ),
            status: <Status tone="quiet">No es un fallo</Status>,
            summary:
              "Se procesaron bien. Se publicarán cuando una persona los apruebe.",
            meta: [],
            href: "/reviews",
          },
        ]
      : []),
  ];

  return (
    <main className="admin-page health">
      <PageHeader
        title="Salud"
        description={
          down.length
            ? `${count(down.length, "servicio no responde", "servicios no responden")}.`
            : problems
              ? `Los servicios responden, pero ${count(problems, "asunto necesita", "asuntos necesitan")} atención.`
              : "Todo responde y no hay nada atascado."
        }
        state={
          <Status
            tone={down.length ? "critical" : problems ? "attention" : "ok"}
          >
            {down.length
              ? "Con interrupciones"
              : problems
                ? "Funciona, con avisos"
                : "Funciona con normalidad"}
          </Status>
        }
      />

      <dl className="strip" aria-label="Servicios">
        {services.map((service) => (
          <div key={service.name}>
            <dt>{service.name}</dt>
            <dd>
              <Status tone={service.ok ? "ok" : "critical"}>
                {service.ok ? "Responde" : "No responde"}
              </Status>
            </dd>
          </div>
        ))}
        <div>
          <dt>Tareas internas</dt>
          <dd>
            {queued("PENDING")} en cola, {retrying} reintentándose
          </dd>
        </div>
        <div>
          <dt>Telemetría</dt>
          <dd>
            {!health.observability?.enabled ? (
              <Status tone="quiet">Apagada</Status>
            ) : health.observability.started ? (
              <Status tone="ok">Activa</Status>
            ) : (
              <Status tone="critical">No pudo arrancar</Status>
            )}
          </dd>
        </div>
      </dl>

      <div className="home">
        <div className="home-main">
          {first ? (
            <section className="lead" aria-labelledby="health-lead">
              <p className="lead-kind">
                Lo primero que resolver
                {first.status}
              </p>
              <h2 id="health-lead">{first.title}</h2>
              {first.summary ? <p>{first.summary}</p> : null}
              {first.meta.length ? (
                <p className="row-meta">
                  {first.meta.map((fact) => (
                    <span key={fact}>{fact}</span>
                  ))}
                </p>
              ) : null}
              {first.href ? (
                <div className="lead-foot">
                  <Link className="button-primary" href={first.href}>
                    {first.action}
                  </Link>
                </div>
              ) : null}
            </section>
          ) : (
            <section className="lead" aria-labelledby="health-lead">
              <h2 id="health-lead">No hay nada que resolver ahora mismo</h2>
              <p>
                Los servicios responden, la búsqueda está al día y no hay tareas
                atascadas.
              </p>
            </section>
          )}

          {rest.length ? (
            <section className="queue" aria-labelledby="health-rest">
              <h2 id="health-rest">{first ? "Después" : "También"}</h2>
              <ul>
                {rest.map((item) => (
                  <li key={item.key}>
                    <Link href={item.href ?? "/admin/health"}>
                      <Icon name={item.icon} size={18} />
                      <span className="queue-text">
                        <strong>{item.title}</strong>
                        <span>
                          {[item.summary, ...item.meta]
                            .filter(Boolean)
                            .join(" ")}
                        </span>
                      </span>
                      {item.status}
                      <span />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section className="queue" aria-labelledby="health-quality">
            <h2 id="health-quality">
              Calidad del conocimiento{" "}
              <Link href="/admin/assurance">Ver todos</Link>
            </h2>
            {urgent.length ? (
              <ul>
                {urgent.slice(0, 5).map((finding) => {
                  const about = describeFinding(finding.code, finding.summary);
                  return (
                    <li key={finding.id}>
                      <Link
                        href={`/admin/assurance?vaultId=${finding.vault_id}&ver=${finding.id}`}
                      >
                        <Icon name="quality" size={18} />
                        <span className="queue-text">
                          <strong>
                            {about.title}
                            {cases(finding) > 1 ? ` (${cases(finding)})` : ""}
                          </strong>
                          <span>{about.impact}</span>
                        </span>
                        <Status
                          tone={
                            finding.severity === "CRITICAL"
                              ? "critical"
                              : "attention"
                          }
                        >
                          Gravedad {codeLabel(finding.severity).toLowerCase()}
                        </Status>
                        <time dateTime={finding.last_seen_at}>
                          {relativeTime(finding.last_seen_at)}
                        </time>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="muted">No hay hallazgos de gravedad alta.</p>
            )}
          </section>
        </div>

        <aside className="home-side" aria-label="Búsqueda y lectores">
          <section aria-labelledby="health-bases">
            <h2 id="health-bases">Búsqueda por base</h2>
            {health.indexes.length ? (
              health.indexes.map((index) => {
                const late = behind(index);
                const current = !late.length && index.status === "CONSISTENT";
                return (
                  <div className="health-item" key={index.vault_id}>
                    <strong>{baseName(index.vault_id)}</strong>
                    <Status tone={current ? "ok" : "attention"}>
                      {current ? "Al día" : "Desactualizada"}
                    </Status>
                    {index.vector_revision ? null : (
                      <p>
                        Busca por palabras. La búsqueda por significado no está
                        activada.
                      </p>
                    )}
                    <TechDetails
                      summary="Versiones"
                      items={[
                        ["Documentos", index.corpus_revision],
                        ["Palabras", index.lexical_revision],
                        ["Significado", index.vector_revision],
                        ["Relaciones", index.graph_revision],
                        ["Contexto", index.context_pack_revision],
                        ["Avisos", index.warnings?.join(", ")],
                      ]}
                    />
                  </div>
                );
              })
            ) : (
              <p className="muted">Todavía no hay ninguna base indexada.</p>
            )}
          </section>

          <section aria-labelledby="health-readers">
            <h2 id="health-readers">Lectores de documentos</h2>
            {adapters.length ? (
              adapters.map((adapter, index) => {
                const [label, tone] = ADAPTER_STATUS[adapter.status ?? ""] ?? [
                  adapter.status ?? "Sin datos",
                  "quiet" as Tone,
                ];
                return (
                  <div
                    className="health-item"
                    key={`${adapter.adapter}-${index}`}
                  >
                    <strong>{adapter.adapter ?? "Sin nombre"}</strong>
                    <Status tone={tone}>{label}</Status>
                    <p>
                      {[
                        adapter.local ? "En este equipo" : "Servicio externo",
                        adapter.ocr ? "lee escaneados" : null,
                        adapter.transcription ? "transcribe audio" : null,
                      ]
                        .filter(Boolean)
                        .join(", ")}
                    </p>
                  </div>
                );
              })
            ) : (
              <p className="muted">El lector no informó de sus capacidades.</p>
            )}
          </section>

          <section aria-labelledby="health-backups">
            <h2 id="health-backups">Copias de seguridad</h2>
            <p className="muted">Esta página no sabe cuándo fue la última.</p>
          </section>
        </aside>
      </div>

      {health.observability?.lastError ? (
        <Notice tone="attention" title="Último error de telemetría">
          <p>{health.observability.lastError}</p>
        </Notice>
      ) : null}

      <footer className="page-reference">
        <span>Para quien opera el servidor:</span>
        <TechDetails summary="Uso de proveedores">
          <p className="muted">
            La API cuenta desde{" "}
            {dateTimeLabel(health.providerActivation?.api.since)}; la lectura de
            documentos sale del historial de procesamiento.
          </p>
          {health.providerActivation?.api.counters.length ? (
            <table className="stack-table">
              <thead>
                <tr>
                  <th>Capacidad</th>
                  <th>Proveedor</th>
                  <th>Resultado</th>
                  <th>Veces</th>
                </tr>
              </thead>
              <tbody>
                {health.providerActivation.api.counters.map((counter) => (
                  <tr
                    key={`${counter.capability}|${counter.provider}|${counter.outcome}`}
                  >
                    <td data-label="Capacidad">{counter.capability}</td>
                    <td data-label="Proveedor">{counter.provider}</td>
                    <td data-label="Resultado">{counter.outcome}</td>
                    <td data-label="Veces">{counter.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p>La API no ha usado proveedores opcionales.</p>
          )}
          {health.providerActivation?.extraction?.length ? (
            <table className="stack-table">
              <thead>
                <tr>
                  <th>Tipo de archivo</th>
                  <th>Lector</th>
                  <th>Intentos</th>
                  <th>Correctos</th>
                  <th>Fallidos</th>
                  <th>Con alternativa</th>
                  <th>OCR pedido</th>
                </tr>
              </thead>
              <tbody>
                {health.providerActivation.extraction.map((row) => (
                  <tr key={`${row.media_type ?? "-"}|${row.provider ?? "-"}`}>
                    <td data-label="Tipo de archivo">
                      {row.media_type ?? "—"}
                    </td>
                    <td data-label="Lector">{row.provider ?? "—"}</td>
                    <td data-label="Intentos">{row.attempts}</td>
                    <td data-label="Correctos">{row.succeeded}</td>
                    <td data-label="Fallidos">{row.failed}</td>
                    <td data-label="Con alternativa">{row.fallback}</td>
                    <td data-label="OCR pedido">{row.ocr_requested}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </TechDetails>
        <TechDetails summary="Registro de errores (JSON)">
          <pre>{JSON.stringify(errors, null, 2)}</pre>
        </TechDetails>
        <TechDetails summary="Estado completo (JSON)">
          <pre>{JSON.stringify(health, null, 2)}</pre>
        </TechDetails>
      </footer>
    </main>
  );
}
