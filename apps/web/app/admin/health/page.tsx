import { akp } from "../../../lib/api";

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

function serviceBadge(ok?: boolean): string {
  return ok ? "UP" : "DEGRADED";
}

function parity(index: HealthResponse["indexes"][number]): {
  status: string;
  detail: string;
} {
  const corpus = index.corpus_revision;
  const tracked = [
    ["lexical", index.lexical_revision],
    ["vector", index.vector_revision],
    ["graph", index.graph_revision],
    ["context", index.context_pack_revision],
  ] as const;
  const mismatches = tracked
    .filter(([, revision]) => revision && corpus && revision !== corpus)
    .map(([name]) => name);
  const missing = tracked
    .filter(([, revision]) => !revision)
    .map(([name]) => name);
  if (mismatches.length) {
    return {
      status: "MISMATCH",
      detail: `Distintos: ${mismatches.join(", ")}`,
    };
  }
  if (missing.length) {
    return { status: "PARTIAL", detail: `Sin revisión: ${missing.join(", ")}` };
  }
  return {
    status: "ALIGNED",
    detail: "Corpus e índices reportan la misma revisión.",
  };
}

export default async function HealthPage() {
  const [health, errors] = await Promise.all([
    akp<HealthResponse>("/v1/operator/health"),
    akp<Record<string, unknown>>("/v1/error-book"),
  ]);
  const pending =
    health.outbox.find((entry) => entry.status === "PENDING")?.count ?? 0;
  const retry =
    health.outbox.find((entry) => entry.status === "RETRY")?.count ?? 0;
  const quarantined =
    health.outbox.find((entry) => entry.status === "QUARANTINED")?.count ?? 0;
  const adapters = health.providers?.adapters ?? [];

  return (
    <main>
      <p className="muted">
        Servicios, providers, paridad de índices y trabajo durable
      </p>
      <h1>Salud operativa</h1>
      <p>
        <span className="badge">{health.status}</span>
      </p>

      <div className="grid">
        <section className="card">
          <span className="muted">Database</span>
          <p className="metric">{serviceBadge(health.services.database?.ok)}</p>
        </section>
        <section className="card">
          <span className="muted">Raw store</span>
          <p className="metric">{serviceBadge(health.services.rawStore?.ok)}</p>
          <small>HTTP {health.services.rawStore?.status ?? "—"}</small>
        </section>
        <section className="card">
          <span className="muted">Extractor</span>
          <p className="metric">
            {serviceBadge(health.services.extractor?.ok)}
          </p>
          <small>HTTP {health.services.extractor?.status ?? "—"}</small>
        </section>
        <section className="card">
          <span className="muted">Stuck jobs</span>
          <p className="metric">{health.stuckJobs.length}</p>
        </section>
      </div>

      <h2>Document Intelligence providers</h2>
      {adapters.length ? (
        <table>
          <thead>
            <tr>
              <th>Adapter</th>
              <th>Estado</th>
              <th>Local</th>
              <th>Capacidades</th>
              <th>Razón</th>
            </tr>
          </thead>
          <tbody>
            {adapters.map((adapter, index) => (
              <tr key={`${adapter.adapter ?? "adapter"}-${index}`}>
                <td>{adapter.adapter ?? "—"}</td>
                <td>{adapter.status ?? "UNKNOWN"}</td>
                <td>{adapter.local ? "sí" : "no"}</td>
                <td>
                  {adapter.ocr ? <span className="badge">OCR</span> : null}
                  {adapter.transcription ? (
                    <span className="badge">TRANSCRIPT</span>
                  ) : null}
                </td>
                <td>{adapter.reason ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="card">
          El extractor no reportó capacidades de proveedor.
        </p>
      )}

      <h2>Paridad corpus / índices</h2>
      {health.indexes.length ? (
        <table>
          <thead>
            <tr>
              <th>Vault</th>
              <th>Estado</th>
              <th>Paridad</th>
              <th>Corpus</th>
              <th>Lexical</th>
              <th>Vector</th>
              <th>Graph</th>
              <th>Context</th>
            </tr>
          </thead>
          <tbody>
            {health.indexes.map((index) => {
              const indexParity = parity(index);
              return (
                <tr key={index.vault_id}>
                  <td>
                    <code>{index.vault_id.slice(0, 8)}</code>
                  </td>
                  <td>{index.status ?? "UNKNOWN"}</td>
                  <td>
                    <span className="badge">{indexParity.status}</span>
                    <br />
                    <small>{indexParity.detail}</small>
                  </td>
                  <td>{index.corpus_revision?.slice(0, 10) ?? "—"}</td>
                  <td>{index.lexical_revision?.slice(0, 10) ?? "—"}</td>
                  <td>{index.vector_revision?.slice(0, 10) ?? "—"}</td>
                  <td>{index.graph_revision?.slice(0, 10) ?? "—"}</td>
                  <td>{index.context_pack_revision?.slice(0, 10) ?? "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <p className="muted">No hay revisiones de índices visibles.</p>
      )}

      <h2 style={{ marginTop: 36, marginBottom: 14 }}>Outbox</h2>
      <div className="metrics-grid">
        <div className="metric-card">
          <div className="metric-card-top">
            <span className="metric-label">Pendientes</span>
            <span
              className={`metric-status-badge ${pending > 0 ? "warning" : "ok"}`}
            >
              {pending > 0 ? `${pending} en cola` : "Al día"}
            </span>
          </div>
          <div className="metric-value-row">
            <span className="metric-number">{pending}</span>
            <span className="metric-context">
              Eventos esperando despacho en outbox
            </span>
          </div>
        </div>
        <div className="metric-card">
          <div className="metric-card-top">
            <span className="metric-label">Reintentos</span>
            <span
              className={`metric-status-badge ${retry > 0 ? "warning" : "ok"}`}
            >
              {retry > 0 ? `${retry} pendientes` : "0 reintentos"}
            </span>
          </div>
          <div className="metric-value-row">
            <span className="metric-number">{retry}</span>
            <span className="metric-context">
              Eventos reprogramados tras fallo transitorio
            </span>
          </div>
        </div>
        <div className="metric-card">
          <div className="metric-card-top">
            <span className="metric-label">En cuarentena</span>
            <span
              className={`metric-status-badge ${quarantined > 0 ? "critical" : "ok"}`}
            >
              {quarantined > 0 ? `${quarantined} aislados` : "0 aislados"}
            </span>
          </div>
          <div className="metric-value-row">
            <span className="metric-number">{quarantined}</span>
            <span className="metric-context">
              Eventos aislados por agotamiento de reintentos
            </span>
          </div>
        </div>
      </div>

      <h2 style={{ marginTop: 36, marginBottom: 14 }}>Controles de calidad</h2>
      <div className="metrics-grid">
        <div className="metric-card">
          <div className="metric-card-top">
            <span className="metric-label">Runs recientes</span>
            <span className="metric-status-badge ok">Activo</span>
          </div>
          <div className="metric-value-row">
            <span className="metric-number">
              {health.assurance.runs.length}
            </span>
            <span className="metric-context">
              Ejecuciones de detectores registradas
            </span>
          </div>
        </div>
        <div className="metric-card">
          <div className="metric-card-top">
            <span className="metric-label">Findings abiertos</span>
            <span
              className={`metric-status-badge ${health.assurance.openFindings.length > 0 ? "warning" : "ok"}`}
            >
              {health.assurance.openFindings.length} anomalías
            </span>
          </div>
          <div className="metric-value-row">
            <span className="metric-number">
              {health.assurance.openFindings.length}
            </span>
            <span className="metric-context">
              Inconsistencias activas detectadas
            </span>
          </div>
        </div>
        <div className="metric-card">
          <div className="metric-card-top">
            <span className="metric-label">Críticos / altos</span>
            <span
              className={`metric-status-badge ${
                health.assurance.openFindings.filter((finding) =>
                  ["CRITICAL", "HIGH"].includes(finding.severity),
                ).length > 0
                  ? "critical"
                  : "ok"
              }`}
            >
              {
                health.assurance.openFindings.filter((finding) =>
                  ["CRITICAL", "HIGH"].includes(finding.severity),
                ).length
              }{" "}
              urgentes
            </span>
          </div>
          <div className="metric-value-row">
            <span className="metric-number">
              {
                health.assurance.openFindings.filter((finding) =>
                  ["CRITICAL", "HIGH"].includes(finding.severity),
                ).length
              }
            </span>
            <span className="metric-context">
              Severidad crítica o alta sin resolver
            </span>
          </div>
        </div>
      </div>
      {health.assurance.openFindings.length ? (
        <table className="findings-table">
          <thead>
            <tr>
              <th className="th-severity">Severidad</th>
              <th className="th-detector">Detector</th>
              <th className="th-code">Código</th>
              <th className="th-resource">Recurso</th>
              <th className="th-finding">Hallazgo</th>
            </tr>
          </thead>
          <tbody>
            {health.assurance.openFindings.map((finding) => (
              <tr key={finding.id}>
                <td className="td-severity">
                  <span className="badge">{finding.severity}</span>
                </td>
                <td className="td-detector">
                  {finding.detector}
                  <br />
                  <small>
                    {finding.detector_version} · {finding.category}
                  </small>
                </td>
                <td className="td-code">
                  <code>{finding.code}</code>
                </td>
                <td className="td-resource">
                  {finding.target_ids.length ? (
                    <div className="resource-id-list">
                      {finding.target_ids.slice(0, 2).map((target) => (
                        <code key={target} className="resource-uuid">
                          {target}
                        </code>
                      ))}
                    </div>
                  ) : (
                    "—"
                  )}
                </td>
                <td className="td-finding">
                  <div className="finding-summary-block">
                    <p className="finding-summary-text">{finding.summary}</p>
                    {finding.proposed_action ? (
                      <small className="finding-action-text">
                        Acción: {finding.proposed_action}
                      </small>
                    ) : null}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="card">
          No hay hallazgos abiertos de los controles de calidad en el alcance
          autorizado.
        </p>
      )}

      <h2>Source connectors</h2>
      {health.connectors.length ? (
        <table>
          <thead>
            <tr>
              <th>Connector</th>
              <th>Estado</th>
              <th>Checkpoint</th>
              <th>Pending / gaps</th>
              <th>ACL incierto</th>
              <th>Tombstones</th>
              <th>Último evento</th>
            </tr>
          </thead>
          <tbody>
            {health.connectors.map((connector) => (
              <tr key={connector.id}>
                <td>
                  {connector.connector_key}
                  <br />
                  <small>{connector.source_system}</small>
                </td>
                <td>{connector.state}</td>
                <td>{String(connector.applied_sequence)}</td>
                <td>
                  {connector.pending_events} / {connector.gap_events}
                </td>
                <td>{connector.uncertain_acl_objects}</td>
                <td>{connector.tombstones}</td>
                <td>{connector.last_event_at ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="card">No hay source connectors registrados.</p>
      )}

      <h2>Activación de providers</h2>
      <p>
        Contadores sin contenido: clase, provider y resultado. La API cuenta
        desde {health.providerActivation?.api.since ?? "—"}; la extracción se
        lee del historial de jobs.
      </p>
      {health.providerActivation?.api.counters.length ? (
        <table>
          <thead>
            <tr>
              <th>Clase</th>
              <th>Provider</th>
              <th>Resultado</th>
              <th>Veces</th>
            </tr>
          </thead>
          <tbody>
            {health.providerActivation.api.counters.map((counter) => (
              <tr
                key={`${counter.capability}|${counter.provider}|${counter.outcome}`}
              >
                <td>{counter.capability}</td>
                <td>{counter.provider}</td>
                <td>{counter.outcome}</td>
                <td>{counter.count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="card">La API no ha activado providers opcionales.</p>
      )}
      {health.providerActivation?.extraction?.length ? (
        <table>
          <thead>
            <tr>
              <th>Tipo de medio</th>
              <th>Extractor</th>
              <th>Intentos</th>
              <th>Correctos</th>
              <th>Fallidos</th>
              <th>Fallback</th>
              <th>OCR pedido</th>
            </tr>
          </thead>
          <tbody>
            {health.providerActivation.extraction.map((row) => (
              <tr key={`${row.media_type ?? "-"}|${row.provider ?? "-"}`}>
                <td>{row.media_type ?? "—"}</td>
                <td>{row.provider ?? "—"}</td>
                <td>{row.attempts}</td>
                <td>{row.succeeded}</td>
                <td>{row.failed}</td>
                <td>{row.fallback}</td>
                <td>{row.ocr_requested}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="card">No hay extracciones registradas en el scope.</p>
      )}

      <h2>Jobs atascados</h2>
      {health.stuckJobs.length ? (
        <table>
          <thead>
            <tr>
              <th>Job</th>
              <th>Estado</th>
              <th>Intentos</th>
              <th>Lease / retry</th>
              <th>Última actualización</th>
            </tr>
          </thead>
          <tbody>
            {health.stuckJobs.map((job) => (
              <tr key={job.id}>
                <td>
                  <a href={`/jobs/${job.id}`}>{job.id.slice(0, 8)}</a>
                </td>
                <td>{job.state}</td>
                <td>
                  {job.attempts}/{job.max_attempts}
                </td>
                <td>
                  lease {job.lease_expires_at ?? "—"}
                  <br />
                  retry {job.next_attempt_at ?? "—"}
                </td>
                <td>{job.updated_at ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="card">
          No se detectaron jobs atascados en el scope autorizado.
        </p>
      )}

      <div className="grid" style={{ marginTop: 20 }}>
        <section className="card">
          <h2>OpenTelemetry</h2>
          <p>
            <span className="badge">
              {health.observability?.enabled
                ? health.observability.started
                  ? "SDK_ACTIVE"
                  : "START_FAILED"
                : "DISABLED"}
            </span>
          </p>
          <p className="muted">
            traces {health.observability?.tracesExporter ?? "none"} · metrics{" "}
            {health.observability?.metricsExporter ?? "none"} · protocol{" "}
            {health.observability?.protocol ?? "—"}
            <br />
            W3C trace context:{" "}
            {health.observability?.w3cTraceContext ? "sí" : "no"}
            {health.observability?.lastError ? (
              <>
                <br />
                error: {health.observability.lastError}
              </>
            ) : null}
          </p>
        </section>
        <section className="card">
          <h2>Backup recency</h2>
          <p>
            <span className="badge">NOT_REPORTED</span>
          </p>
          <p className="muted">
            El runtime actual ejecuta backup/restore gates, pero no persiste una
            marca canónica de último backup para esta vista.
          </p>
        </section>
      </div>

      <details style={{ marginTop: 20 }}>
        <summary>Error Book</summary>
        <pre>{JSON.stringify(errors, null, 2)}</pre>
      </details>
      <details>
        <summary>Inspeccionar health JSON</summary>
        <pre>{JSON.stringify(health, null, 2)}</pre>
      </details>
    </main>
  );
}
