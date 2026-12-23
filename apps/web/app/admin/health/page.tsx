import { localized, t } from "../../../lib/i18n";
import { RawData } from "../../components/raw-data";
import type { ReactNode } from "react";
import Link from "next/link";
import { Icon, type IconName } from "../../components/icons";
import {
  Notice,
  Facts,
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
    [t("palabras"), index.lexical_revision],
    [t("significado"), index.vector_revision],
    [t("relaciones"), index.graph_revision],
    [t("contexto para agentes"), index.context_pack_revision],
  ] as const;
  return tracked
    .filter(
      ([, revision]) =>
        revision && index.corpus_revision && revision !== index.corpus_revision,
    )
    .map(([name]) => name);
}

const ADAPTER_STATUS: Record<string, [string, Tone]> = localized(() => ({
  CONFIGURED: [t("Disponible"), "ok"],
  CAPABILITY_NOT_CONFIGURED: [t("Sin configurar"), "quiet"],
  DEGRADED: [t("Con fallos"), "attention"],
  UNAVAILABLE: [t("No disponible"), "quiet"],
  DISABLED: [t("Apagado"), "quiet"],
}));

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
    t`Base ${id.slice(0, 8)}`;
  const queued = (status: string) =>
    Number(health.outbox.find((entry) => entry.status === status)?.count ?? 0);
  const quarantined = queued("QUARANTINED");
  const retrying = queued("RETRY");
  const services = [
    {
      name: t("Base de datos"),
      ok: health.services.database?.ok,
      impact: t("Sin ella no se puede consultar ni guardar nada."),
      code: null,
    },
    {
      name: t("Almacén de originales"),
      ok: health.services.rawStore?.ok,
      impact: t("Sin él no se pueden subir archivos ni abrir los originales."),
      code: health.services.rawStore?.status,
    },
    {
      name: t("Lector de documentos"),
      ok: health.services.extractor?.ok,
      impact: t(
        "Sin él los archivos nuevos se quedan en cola; lo ya incorporado se sigue pudiendo consultar.",
      ),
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
      title: t`${service.name}: no responde`,
      status: <Status tone="critical">{t("Interrumpido")}</Status>,
      summary: service.impact,
      meta: service.code ? [t`Respuesta HTTP ${service.code}`] : [],
    })),
    ...outdated.map((index): Item => ({
      key: index.vault_id,
      icon: "base",
      title: t`${baseName(index.vault_id)}: búsqueda desactualizada`,
      status: <Status tone="attention">{t("Desactualizada")}</Status>,
      summary: behind(index).length
        ? t`Los últimos cambios aprobados aún no están en la búsqueda por ${behind(index).join(", ")}.`
        : t("El último indexado no terminó bien."),
      meta: [],
      href: `/knowledge-bases/${index.vault_id}`,
      action: t("Ver la base"),
    })),
    ...stuck.map((job): Item => {
      const state = jobState(job.state);
      return {
        key: job.id,
        icon: "processing",
        title: t`Un documento no avanza en ${baseName(job.vault_id)}`,
        status: <Status tone={state.tone}>{state.label}</Status>,
        summary: null,
        meta: [
          t`Intento ${job.attempts} de ${job.max_attempts}.`,
          t`Última señal el ${dateTimeLabel(job.updated_at)}.`,
        ],
        href: `/jobs/${job.id}`,
        action: t("Ver qué pasó"),
      };
    }),
    ...connectors.map((connector): Item => ({
      key: connector.id,
      icon: "connector",
      title: t`Conector ${connector.connector_key}`,
      status: <Status tone="attention">{t("Con avisos")}</Status>,
      summary: `${
        [
          Number(connector.pending_events)
            ? t`${count(Number(connector.pending_events), t("cambio"), t("cambios"))} sin aplicar`
            : null,
          Number(connector.gap_events)
            ? `${count(Number(connector.gap_events), t("aviso perdido"), t("avisos perdidos"))}`
            : null,
          Number(connector.uncertain_acl_objects)
            ? t`${count(Number(connector.uncertain_acl_objects), t("elemento oculto"), t("elementos ocultos"))} por permisos dudosos`
            : null,
        ]
          .filter(Boolean)
          .join(", ") || t("No está activo")
      }.`,
      meta: [
        connector.last_event_at
          ? t`Último cambio aplicado el ${dateTimeLabel(connector.last_event_at)}.`
          : t("Todavía no ha aplicado ningún cambio."),
      ],
      href: `/admin/connectors?vaultId=${connector.vault_id}&ver=${connector.id}`,
      action: t("Ver conector"),
    })),
    ...(quarantined
      ? [
          {
            key: "quarantined",
            icon: "alert" as const,
            title: count(
              quarantined,
              t("tarea interna apartada"),
              t("tareas internas apartadas"),
            ),
            status: <Status tone="critical">{t("Apartada")}</Status>,
            summary: t(
              "Agotó sus reintentos. Quien opera el servidor debe revisarla.",
            ),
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
              t("documento espera revisión"),
              t("documentos esperan revisión"),
            ),
            status: <Status tone="quiet">{t("No es un fallo")}</Status>,
            summary: t(
              "Se procesaron bien. Se publicarán cuando una persona los apruebe.",
            ),
            meta: [],
            href: "/reviews",
          },
        ]
      : []),
  ];

  return (
    <main className="admin-page health">
      <PageHeader
        title={t("Salud")}
        description={
          down.length
            ? `${count(down.length, t("servicio no responde"), t("servicios no responden"))}.`
            : problems
              ? t`Los servicios responden, pero ${count(problems, t("asunto necesita"), t("asuntos necesitan"))} atención.`
              : t("Todo responde y no hay nada atascado.")
        }
        state={
          <Status
            tone={down.length ? "critical" : problems ? "attention" : "ok"}
          >
            {down.length
              ? t("Con interrupciones")
              : problems
                ? t("Funciona, con avisos")
                : t("Funciona con normalidad")}
          </Status>
        }
      />

      <dl className="strip" aria-label={t("Servicios")}>
        {services.map((service) => (
          <div key={service.name}>
            <dt>{service.name}</dt>
            <dd>
              <Status tone={service.ok ? "ok" : "critical"}>
                {service.ok ? t("Responde") : t("No responde")}
              </Status>
            </dd>
          </div>
        ))}
        <div>
          <dt>{t("Tareas internas")}</dt>
          <dd>
            {queued("PENDING")}
            {t(" en cola, ")}
            {retrying}
            {t(" reintentándose")}
          </dd>
        </div>
        <div>
          <dt>{t("Telemetría")}</dt>
          <dd>
            {!health.observability?.enabled ? (
              <Status tone="quiet">{t("Apagada")}</Status>
            ) : health.observability.started ? (
              <Status tone="ok">{t("Activa")}</Status>
            ) : (
              <Status tone="critical">{t("No pudo arrancar")}</Status>
            )}
          </dd>
        </div>
      </dl>

      <div className="home">
        <div className="home-main">
          {first ? (
            <section className="lead" aria-labelledby="health-lead">
              <p className="lead-kind">
                {t("Lo primero que resolver")}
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
              <h2 id="health-lead">
                {t("No hay nada que resolver ahora mismo")}
              </h2>
              <p>
                {t(
                  "Los servicios responden, la búsqueda está al día y no hay tareas atascadas.",
                )}
              </p>
            </section>
          )}

          {rest.length ? (
            <section className="queue" aria-labelledby="health-rest">
              <h2 id="health-rest">{first ? t("Después") : t("También")}</h2>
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
              {t("Calidad del conocimiento")}{" "}
              <Link href="/admin/assurance">{t("Ver todos")}</Link>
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
                          {t("Gravedad ")}
                          {codeLabel(finding.severity).toLowerCase()}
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
              <p className="muted">{t("No hay hallazgos de gravedad alta.")}</p>
            )}
          </section>
        </div>

        <aside className="home-side" aria-label={t("Búsqueda y lectores")}>
          <section aria-labelledby="health-bases">
            <h2 id="health-bases">{t("Búsqueda por base")}</h2>
            {health.indexes.length ? (
              health.indexes.map((index) => {
                const late = behind(index);
                const current = !late.length && index.status === "CONSISTENT";
                return (
                  <div className="health-item" key={index.vault_id}>
                    <strong>{baseName(index.vault_id)}</strong>
                    <Status tone={current ? "ok" : "attention"}>
                      {current ? t("Al día") : t("Desactualizada")}
                    </Status>
                    {index.vector_revision ? null : (
                      <p>
                        {t(
                          "Busca por palabras. La búsqueda por significado no está activada.",
                        )}
                      </p>
                    )}
                    <TechDetails
                      summary={t("Versiones")}
                      items={[
                        [t("Documentos"), index.corpus_revision],
                        [t("Palabras"), index.lexical_revision],
                        [t("Significado"), index.vector_revision],
                        [t("Relaciones"), index.graph_revision],
                        [t("Contexto"), index.context_pack_revision],
                        [t("Avisos"), index.warnings?.join(", ")],
                      ]}
                    />
                  </div>
                );
              })
            ) : (
              <p className="muted">
                {t("Todavía no hay ninguna base indexada.")}
              </p>
            )}
          </section>

          <section aria-labelledby="health-readers">
            <h2 id="health-readers">{t("Lectores de documentos")}</h2>
            {adapters.length ? (
              adapters.map((adapter, index) => {
                const [label, tone] = ADAPTER_STATUS[adapter.status ?? ""] ?? [
                  adapter.status ?? t("Sin datos"),
                  "quiet" as Tone,
                ];
                return (
                  <div
                    className="health-item"
                    key={`${adapter.adapter}-${index}`}
                  >
                    <strong>{adapter.adapter ?? t("Sin nombre")}</strong>
                    <Status tone={tone}>{label}</Status>
                    <p>
                      {[
                        adapter.local
                          ? t("En este equipo")
                          : t("Servicio externo"),
                        adapter.ocr ? t("lee escaneados") : null,
                        adapter.transcription ? t("transcribe audio") : null,
                      ]
                        .filter(Boolean)
                        .join(", ")}
                    </p>
                  </div>
                );
              })
            ) : (
              <p className="muted">
                {t("El lector no informó de sus capacidades.")}
              </p>
            )}
          </section>

          <section aria-labelledby="health-backups">
            <h2 id="health-backups">{t("Copias de seguridad")}</h2>
            <p className="muted">
              {t("Esta página no sabe cuándo fue la última.")}
            </p>
          </section>
        </aside>
      </div>

      {health.observability?.lastError ? (
        <Notice tone="attention" title={t("Último error de telemetría")}>
          <p>{health.observability.lastError}</p>
        </Notice>
      ) : null}

      <footer className="page-reference">
        <span>{t("Para quien opera el servidor:")}</span>
        <TechDetails summary={t("Uso de proveedores")}>
          <p className="muted">
            {t("La API cuenta desde")}{" "}
            {dateTimeLabel(health.providerActivation?.api.since)}
            {t(
              "; la lectura de documentos sale del historial de procesamiento.",
            )}
          </p>
          {health.providerActivation?.api.counters.length ? (
            <table className="stack-table">
              <thead>
                <tr>
                  <th>{t("Capacidad")}</th>
                  <th>{t("Proveedor")}</th>
                  <th>{t("Resultado")}</th>
                  <th>{t("Veces")}</th>
                </tr>
              </thead>
              <tbody>
                {health.providerActivation.api.counters.map((counter) => (
                  <tr
                    key={`${counter.capability}|${counter.provider}|${counter.outcome}`}
                  >
                    <td data-label={t("Capacidad")}>{counter.capability}</td>
                    <td data-label={t("Proveedor")}>{counter.provider}</td>
                    <td data-label={t("Resultado")}>{counter.outcome}</td>
                    <td data-label={t("Veces")}>{counter.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p>{t("La API no ha usado proveedores opcionales.")}</p>
          )}
          {health.providerActivation?.extraction?.length ? (
            <section className="drawer-group">
              <h3>{t("Lectura de documentos")}</h3>
              <Facts
                items={health.providerActivation.extraction.map(
                  (row): [string, string] => [
                    `${row.media_type ?? t("Sin tipo")}, ${row.provider ?? t("sin lector")}`,
                    t`${row.attempts} intentos, ${row.succeeded} correctos, ${row.failed} fallidos, ${row.fallback} con alternativa, ${row.ocr_requested} con OCR pedido`,
                  ],
                )}
              />
            </section>
          ) : null}
        </TechDetails>
        <TechDetails summary={t("Registros completos")}>
          <RawData
            name={t("Estado del sistema")}
            file="estado.json"
            value={JSON.stringify(health, null, 2)}
          />
          <RawData
            name={t("Errores")}
            file="errores.json"
            value={JSON.stringify(errors, null, 2)}
          />
        </TechDetails>
      </footer>
    </main>
  );
}
