import {
  MODEL_ROLE_INFO,
  SEARCH_TASK_LABELS,
  modelFailure,
} from "../../../lib/settings";
import { can } from "../../../lib/can";
import { NoAccess } from "../../components/if-may";
import { NoBase } from "../../components/no-base";
import { mediaLabel } from "../../../lib/knowledge-words";
import { localized, t } from "../../../lib/i18n";
import { RawData } from "../../components/raw-data";
import { Fragment, type ReactNode } from "react";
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
import { akp, akpVaults } from "../../../lib/api";
import { describeFinding } from "../../../lib/findings";
import { jobState, waitsForPerson } from "../../../lib/job-state";
import {
  codeLabel,
  dateTimeLabel,
  relativeTime,
  timeAgo,
} from "../../../lib/labels";

interface HealthResponse {
  status: string;
  services: {
    database?: { ok?: boolean };
    rawStore?: { ok?: boolean; status?: number | null };
    extractor?: { ok?: boolean; status?: number | null };
    worker?: { ok?: boolean; lastSeenAt?: string | null };
  };
  failingModels?: Array<{
    spaceId: string;
    /** The base whose search uses it; absent for the models of the space. */
    vaultId?: string;
    role: string;
    model: string;
    lastFailedAt: string;
    lastError: string | null;
  }>;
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
  DEGRADED: [t("Con fallos"), "attention"],
  UNAVAILABLE: [t("No disponible"), "quiet"],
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
  const registry = await akpVaults<{ id: string; name: string }>();
  if (!registry.vaults.length)
    return (
      <main>
        <PageHeader title={t("Salud")} />
        <NoBase scene="measure" />
      </main>
    );
  if (!(await can("admin")))
    return (
      <main>
        <PageHeader title={t("Salud")} />
        <NoAccess scene="measure">
          {t("Aquí entra quien administra todo el espacio.")}
        </NoAccess>
      </main>
    );

  const [health, errors] = await Promise.all([
    akp<HealthResponse>("/v1/operator/health"),
    akp<Record<string, unknown>>("/v1/error-book"),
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
    {
      name: t("Trabajos en segundo plano"),
      ok: health.services.worker?.ok,
      impact: t(
        "Sin ellos no se procesan los archivos ni aparece en las búsquedas lo que se aprueba. Arranca el proceso «worker».",
      ),
      code: null,
    },
  ];
  const down = services.filter((service) => !service.ok);
  const waiting = health.stuckJobs.filter((job) => waitsForPerson(job.state));
  const stuck = health.stuckJobs.filter((job) => !waitsForPerson(job.state));
  const stuckGroups = [
    ...stuck
      .reduce((groups, job) => {
        const key = `${job.vault_id} ${job.state}`;
        const group = groups.get(key);
        if (group) group.count += 1;
        else groups.set(key, { first: job, count: 1 });
        return groups;
      }, new Map<string, { first: (typeof stuck)[number]; count: number }>())
      .values(),
  ].sort(
    (left, right) =>
      Number(right.first.state === "FAILED") -
      Number(left.first.state === "FAILED"),
  );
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
  // One row per problem, however many documents it touches.
  const urgent = [
    ...serious
      .reduce((groups, finding) => {
        groups.set(finding.code, [
          ...(groups.get(finding.code) ?? []),
          finding,
        ]);
        return groups;
      }, new Map<string, typeof serious>())
      .values(),
  ];
  const failingModels = health.failingModels ?? [];
  const problems =
    down.length +
    failingModels.length +
    stuckGroups.length +
    outdated.length +
    connectors.length +
    (quarantined ? 1 : 0);
  // What is not set up does nothing here, so it is not named.
  const adapters = (health.providers?.adapters ?? []).filter(
    ({ status }) =>
      !["CAPABILITY_NOT_CONFIGURED", "DISABLED"].includes(status ?? ""),
  );
  const attention: Item[] = [
    ...down.map((service): Item => ({
      key: service.name,
      icon: "health",
      title: t`${service.name}: no responde`,
      status: <Status tone="critical">{t("Interrumpido")}</Status>,
      summary: service.impact,
      meta: service.code ? [t`Respuesta HTTP ${service.code}`] : [],
    })),
    ...failingModels.map((one): Item => ({
      key: `${one.vaultId ?? one.spaceId}:${one.role}`,
      icon: "health",
      title: t`${
        one.vaultId
          ? `${baseName(one.vaultId)}, ${SEARCH_TASK_LABELS[one.role] ?? one.role}`
          : (MODEL_ROLE_INFO[one.role as keyof typeof MODEL_ROLE_INFO]?.label ??
            one.role)
      }: el modelo falla`,
      status: <Status tone="attention">{one.model}</Status>,
      summary: t`No la hace: ${modelFailure(one.lastError)}.`,
      meta: [t`Falló ${timeAgo(one.lastFailedAt)}`],
      href: one.vaultId
        ? `/knowledge-bases/${one.vaultId}?tab=settings`
        : `/admin/models?space=${one.spaceId}`,
      action: t("Ver el modelo"),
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
    ...stuckGroups.map(({ first, count: total }): Item => {
      const state = jobState(first.state);
      const failed = ["FAILED", "QUARANTINED"].includes(first.state);
      return {
        key: first.id,
        icon: "processing",
        title: `${count(
          total,
          failed ? t("documento falló") : t("documento no avanza"),
          failed ? t("documentos fallaron") : t("documentos no avanzan"),
        )} en ${baseName(first.vault_id)}`,
        status: <Status tone={state.tone}>{state.label}</Status>,
        summary: null,
        meta: first.updated_at
          ? [t`Última señal ${timeAgo(first.updated_at)}.`]
          : [],
        href:
          total === 1
            ? `/jobs/${first.id}`
            : `/jobs?grupo=${failed ? "problema" : "curso"}`,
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
        state={
          <Status
            tone={down.length ? "critical" : problems ? "attention" : "ok"}
          >
            {down.length
              ? count(
                  down.length,
                  t("servicio no responde"),
                  t("servicios no responden"),
                )
              : problems
                ? t`Funciona, con ${count(problems, t("aviso"), t("avisos"))}`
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
        {health.observability?.enabled ? (
          <div>
            <dt>{t("Telemetría")}</dt>
            <dd>
              {health.observability.started ? (
                <Status tone="ok">{t("Activa")}</Status>
              ) : (
                <Status tone="critical">{t("No pudo arrancar")}</Status>
              )}
            </dd>
          </div>
        ) : null}
      </dl>

      <div className="columns">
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
            </section>
          )}

          {rest.length ? (
            <section className="section queue" aria-labelledby="health-rest">
              <h2 id="health-rest">{first ? t("Después") : t("También")}</h2>
              <ul>
                {rest.map((item) => (
                  <li key={item.key}>
                    <Problem item={item} />
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section className="section queue" aria-labelledby="health-quality">
            <div className="section-head">
              <h2 id="health-quality">{t("Calidad del conocimiento")}</h2>
              <Link href="/admin/assurance">{t("Ver todos")}</Link>
            </div>
            {urgent.length ? (
              <ul>
                {urgent.slice(0, 5).map((group) => {
                  const finding = group[0]!;
                  const bases = [
                    ...new Set(group.map(({ vault_id }) => vault_id)),
                  ];
                  return (
                    <li key={finding.id}>
                      <Link
                        href={`/admin/assurance?vaultId=${finding.vault_id}&ver=${finding.id}`}
                      >
                        <Icon name="quality" size={18} />
                        <span className="queue-text">
                          <strong>
                            {
                              describeFinding(finding.code, finding.summary)
                                .title
                            }
                          </strong>
                          <span>
                            {count(
                              group.length,
                              t("documento en"),
                              t("documentos en"),
                            )}{" "}
                            {bases.length > 2
                              ? t`${bases.length} bases`
                              : bases.map(baseName).join(", ")}
                          </span>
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

        <aside className="aside" aria-label={t("Búsqueda y lectores")}>
          <section aria-labelledby="health-bases">
            <h2 id="health-bases">{t("Búsqueda por base")}</h2>
            {health.indexes.length ? (
              <>
                <dl className="aside-states">
                  {health.indexes.map((index) => {
                    const current =
                      !behind(index).length && index.status === "CONSISTENT";
                    return (
                      <Fragment key={index.vault_id}>
                        <dt>{baseName(index.vault_id)}</dt>
                        <dd>
                          <Status tone={current ? "ok" : "attention"}>
                            {current ? t("Al día") : t("Desactualizada")}
                          </Status>
                        </dd>
                      </Fragment>
                    );
                  })}
                </dl>
                <TechDetails summary={t("Versiones")}>
                  {health.indexes.map((index) => (
                    <section className="drawer-group" key={index.vault_id}>
                      <h3>{baseName(index.vault_id)}</h3>
                      <Facts
                        items={[
                          [t("Documentos"), index.corpus_revision],
                          [t("Palabras"), index.lexical_revision],
                          [
                            t("Significado"),
                            index.vector_revision ?? t("Sin activar"),
                          ],
                          [t("Relaciones"), index.graph_revision],
                          [t("Contexto"), index.context_pack_revision],
                          [t("Avisos"), index.warnings?.join(", ")],
                        ]}
                      />
                    </section>
                  ))}
                </TechDetails>
              </>
            ) : (
              <p className="muted">
                {t("Todavía no hay ninguna base indexada.")}
              </p>
            )}
          </section>

          {adapters.length ? (
            <section aria-labelledby="health-readers">
              <h2 id="health-readers">{t("Lectores de documentos")}</h2>
              <dl className="aside-states">
                {adapters.map((adapter, index) => {
                  const [label, tone] = ADAPTER_STATUS[
                    adapter.status ?? ""
                  ] ?? [adapter.status ?? t("Sin datos"), "quiet" as Tone];
                  return (
                    <Fragment key={`${adapter.adapter}-${index}`}>
                      <dt>
                        {adapter.adapter ?? t("Sin nombre")}
                        <small>
                          {[
                            adapter.local
                              ? t("En este equipo")
                              : t("Servicio externo"),
                            adapter.ocr ? t("lee escaneados") : null,
                            adapter.transcription
                              ? t("transcribe audio")
                              : null,
                          ]
                            .filter(Boolean)
                            .join(", ")}
                        </small>
                      </dt>
                      <dd>
                        <Status tone={tone}>{label}</Status>
                      </dd>
                    </Fragment>
                  );
                })}
              </dl>
            </section>
          ) : null}
        </aside>
      </div>

      {health.observability?.lastError ? (
        <Notice tone="attention" title={t("Último error de telemetría")}>
          <p>{health.observability.lastError}</p>
        </Notice>
      ) : null}

      <footer className="page-reference">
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
                    `${row.media_type ? mediaLabel(row.media_type) : t("Sin tipo")}, ${readerName(row.provider)}`,
                    [
                      t`${row.succeeded} de ${row.attempts} leídos`,
                      row.failed ? t`${row.failed} fallidos` : "",
                      row.fallback ? t`${row.fallback} con otro lector` : "",
                      row.ocr_requested
                        ? t`${row.ocr_requested} con reconocimiento de texto pedido`
                        : "",
                    ]
                      .filter(Boolean)
                      .join(", "),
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

/** Who read a document, by its name or by what it does. */
function readerName(provider: string | null | undefined): string {
  if (!provider) return t("sin lector");
  if (provider === "deterministic-baseline") return t("lector propio");
  if (provider === "rapidocr" || provider === "tesseract-ocr")
    return t("reconocimiento de texto");
  if (provider === "pdf-by-page") return t("lector propio, página por página");
  return provider;
}

/** One line to resolve; it is a link only when there is somewhere to go. */
function Problem({ item }: { item: Item }) {
  const line = (
    <>
      <Icon name={item.icon} size={18} />
      <span className="queue-text">
        <strong>{item.title}</strong>
        <span>{[item.summary, ...item.meta].filter(Boolean).join(" ")}</span>
      </span>
      {item.status}
      <span />
    </>
  );
  return item.href ? (
    <Link href={item.href}>{line}</Link>
  ) : (
    <div className="queue-line">{line}</div>
  );
}
