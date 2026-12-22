import { randomUUID } from "node:crypto";
import Link from "next/link";
import { revalidatePath } from "next/cache";
import { akp } from "../../../lib/api";
import {
  CATEGORY_LABELS,
  DETECTOR_LABELS,
  FINDING_ACTIONS,
  RUN_TRIGGER,
  wording,
} from "../../../lib/assurance";
import { describeFinding } from "../../../lib/findings";
import { codeLabel, dateTimeLabel } from "../../../lib/labels";
import {
  Empty,
  PageHeader,
  Row,
  Rows,
  Section,
  Status,
  TechDetails,
  type Tone,
} from "../../components/ui";
import { BaseSwitcher, NO_BASES } from "../base-switcher";

type Vault = {
  id: string;
  space_id: string;
  vault_key: string;
  name: string;
};

type AssuranceRun = {
  id: string;
  trigger: string;
  detectors: string[];
  status: string;
  cursor?: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
  next_attempt_at?: string | null;
  completed_at?: string | null;
  created_at: string;
  result_summary?: Record<string, unknown>;
};

type AssuranceFinding = {
  id: string;
  run_id: string;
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
  status: "OPEN" | "ACKNOWLEDGED" | "RESOLVED" | "FALSE_POSITIVE";
  proposed_action?: string | null;
  revision_set?: Record<string, unknown> | null;
  metadata?: Record<string, unknown>;
  first_seen_at: string;
  last_seen_at: string;
  resolved_at?: string | null;
};

const STATUS_LABELS: Record<AssuranceFinding["status"], string> = {
  OPEN: "Abierto",
  ACKNOWLEDGED: "Visto",
  RESOLVED: "Resuelto",
  FALSE_POSITIVE: "Falso positivo",
};

const FINDING_STATUSES = Object.keys(STATUS_LABELS) as Array<
  AssuranceFinding["status"]
>;

type Capabilities = {
  detectors: string[];
  implementedDetectors: string[];
  findingAuthority: string;
  externalContentTrust: string;
};

const FINDING_TONE: Readonly<Record<string, Tone>> = {
  CRITICAL: "critical",
  HIGH: "attention",
};

const RUN_STATUS: Readonly<Record<string, [string, Tone]>> = {
  PENDING: ["En cola", "quiet"],
  RUNNING: ["En curso", "quiet"],
  COMPLETED: ["Terminada", "ok"],
  FAILED: ["Falló", "critical"],
  CANCELLED: ["Cancelada", "quiet"],
};

const RUNS_SHOWN = 5;

const DESCRIPTION =
  "Comprobaciones automáticas que buscan problemas en el conocimiento. Solo avisan: no cambian lo aprobado.";

/** The document a finding is about, when the detector recorded its path. */
const subjectPath = (finding: AssuranceFinding): string | null =>
  typeof finding.metadata?.path === "string" ? finding.metadata.path : null;

export default async function AssurancePage({
  searchParams,
}: {
  searchParams: Promise<{
    vaultId?: string;
    status?: string;
    severity?: string;
    category?: string;
    detector?: string;
  }>;
}) {
  const query = await searchParams;
  const vaultResponse = await akp<{ vaults: Vault[] }>("/v1/vaults");
  const selected =
    vaultResponse.vaults.find((vault) => vault.id === query.vaultId) ??
    vaultResponse.vaults[0];

  if (!selected) {
    return (
      <main className="admin-page">
        <PageHeader title="Controles de calidad" description={DESCRIPTION} />
        <Empty>{NO_BASES}</Empty>
      </main>
    );
  }

  const runParams = new URLSearchParams({
    spaceId: selected.space_id,
    vaultId: selected.id,
    limit: "100",
  });
  const findingParams = new URLSearchParams({
    spaceId: selected.space_id,
    vaultId: selected.id,
    limit: "200",
  });
  if (query.status) findingParams.set("status", query.status);
  if (query.severity) findingParams.set("severity", query.severity);
  if (query.category) findingParams.set("category", query.category);
  if (query.detector) findingParams.set("detector", query.detector);

  const [runResponse, findingResponse, capabilities] = await Promise.all([
    akp<{ runs: AssuranceRun[] }>(`/v1/assurance/runs?${runParams.toString()}`),
    akp<{ findings: AssuranceFinding[] }>(
      `/v1/assurance/findings?${findingParams.toString()}`,
    ),
    akp<Capabilities>("/v1/assurance/capabilities"),
  ]);

  async function runAssurance(formData: FormData) {
    "use server";
    const spaceId = String(formData.get("spaceId") ?? "");
    const vaultId = String(formData.get("vaultId") ?? "");
    const idempotencyKey = String(formData.get("idempotencyKey") ?? "");
    if (!spaceId || !vaultId || !idempotencyKey) {
      throw new Error("ASSURANCE_RUN_SCOPE_REQUIRED");
    }
    await akp("/v1/assurance/runs", {
      method: "POST",
      headers: { "idempotency-key": idempotencyKey },
      body: JSON.stringify({ spaceId, vaultId }),
    });
    revalidatePath("/admin/assurance");
  }

  async function requestFindingAction(formData: FormData) {
    "use server";
    const findingId = String(formData.get("findingId") ?? "");
    const action = String(formData.get("action") ?? "");
    const reason = String(formData.get("reason") ?? "").trim();
    if (!findingId || !["PROMOTION", "RECOMPILE", "REINDEX"].includes(action)) {
      throw new Error("ASSURANCE_FINDING_ACTION_REQUIRED");
    }
    await akp(`/v1/assurance/findings/${findingId}/actions`, {
      method: "POST",
      body: JSON.stringify({
        action,
        ...(reason ? { reason } : {}),
      }),
    });
    revalidatePath("/admin/assurance");
  }

  async function updateFinding(formData: FormData) {
    "use server";
    const findingId = String(formData.get("findingId") ?? "");
    const status = String(formData.get("status") ?? "");
    const reason = String(formData.get("reason") ?? "").trim();
    if (!findingId || !status) {
      throw new Error("ASSURANCE_FINDING_STATUS_REQUIRED");
    }
    await akp(`/v1/assurance/findings/${findingId}/status`, {
      method: "POST",
      body: JSON.stringify({
        status,
        ...(reason ? { reason } : {}),
      }),
    });
    revalidatePath("/admin/assurance");
  }

  const { findings } = findingResponse;
  const { runs } = runResponse;
  const filtered = Boolean(
    query.status || query.severity || query.category || query.detector,
  );
  const urgent = findings.filter(
    (finding) =>
      finding.status === "OPEN" &&
      ["CRITICAL", "HIGH"].includes(finding.severity),
  ).length;
  const categories = Object.keys(CATEGORY_LABELS);
  if (query.category && !categories.includes(query.category))
    categories.push(query.category);

  return (
    <main className="admin-page">
      <PageHeader
        title="Controles de calidad"
        description={DESCRIPTION}
        state={
          <>
            <BaseSwitcher
              bases={vaultResponse.vaults}
              selected={selected}
              path="/admin/assurance"
            />
            {filtered ? null : (
              <Status tone={urgent ? "attention" : "ok"}>
                {urgent
                  ? `${urgent} ${urgent === 1 ? "abierto de gravedad alta o crítica" : "abiertos de gravedad alta o crítica"}`
                  : "Nada grave abierto"}
              </Status>
            )}
            {runs[0] ? (
              <span>
                Última comprobación el {dateTimeLabel(runs[0].created_at)}
              </span>
            ) : null}
          </>
        }
        actions={
          <form action={runAssurance}>
            <input type="hidden" name="spaceId" value={selected.space_id} />
            <input type="hidden" name="vaultId" value={selected.id} />
            <input
              type="hidden"
              name="idempotencyKey"
              value={`web-assurance-${randomUUID()}`}
            />
            <button type="submit" className="button-primary">
              Comprobar ahora
            </button>
          </form>
        }
      />

      <Section
        id="findings"
        title="Hallazgos"
        description="Marca como «Visto» lo que ya conoces y como «Resuelto» lo que ya se arregló. El cambio queda en la auditoría y no modifica ningún documento."
      >
        <details className="tech" open={filtered}>
          <summary>
            {filtered ? "Filtros aplicados" : "Filtrar la lista"}
          </summary>
          <form method="get" className="form-line">
            <input type="hidden" name="vaultId" value={selected.id} />
            <label>
              Estado
              <select name="status" defaultValue={query.status ?? ""}>
                <option value="">Todos</option>
                {FINDING_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {STATUS_LABELS[status]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Gravedad
              <select name="severity" defaultValue={query.severity ?? ""}>
                <option value="">Todas</option>
                {["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"].map(
                  (severity) => (
                    <option key={severity} value={severity}>
                      {codeLabel(severity)}
                    </option>
                  ),
                )}
              </select>
            </label>
            <label>
              Comprobación
              <select name="detector" defaultValue={query.detector ?? ""}>
                <option value="">Todas</option>
                {capabilities.implementedDetectors.map((detector) => (
                  <option key={detector} value={detector}>
                    {wording(DETECTOR_LABELS, detector)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Tema
              <select name="category" defaultValue={query.category ?? ""}>
                <option value="">Todos</option>
                {categories.map((category) => (
                  <option key={category} value={category}>
                    {wording(CATEGORY_LABELS, category)}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit">Filtrar</button>
            {filtered ? (
              <Link
                className="button"
                href={`/admin/assurance?vaultId=${selected.id}`}
              >
                Quitar filtros
              </Link>
            ) : null}
          </form>
        </details>

        {findings.length ? (
          <Rows>
            {findings.map((finding) => {
              const about = describeFinding(finding.code, finding.summary);
              const path = subjectPath(finding);
              const action = finding.proposed_action
                ? FINDING_ACTIONS[finding.proposed_action]
                : undefined;
              const requestable =
                action?.button &&
                ["OPEN", "ACKNOWLEDGED"].includes(finding.status);
              return (
                <Row
                  key={finding.id}
                  title={about.title}
                  status={
                    <Status tone={FINDING_TONE[finding.severity] ?? "quiet"}>
                      Gravedad {codeLabel(finding.severity).toLowerCase()}
                    </Status>
                  }
                  summary={about.impact}
                  meta={[
                    <strong key="state">
                      {STATUS_LABELS[finding.status] ?? finding.status}
                    </strong>,
                    path ? `Documento ${path}` : null,
                    `Detectado por última vez el ${dateTimeLabel(finding.last_seen_at)}`,
                  ]}
                  detail={
                    <>
                      {finding.proposed_action && !action ? (
                        <p className="row-summary">
                          Qué hacer: {finding.proposed_action}
                        </p>
                      ) : action ? (
                        <p className="row-summary">Qué hacer: {action.next}</p>
                      ) : null}
                      <details className="tech">
                        <summary>
                          Gestionar
                          <span className="visually-hidden">
                            {" "}
                            el hallazgo «{about.title}»
                          </span>
                        </summary>
                        <div className="form-stack is-wide">
                          <form action={updateFinding} className="form-line">
                            <input
                              type="hidden"
                              name="findingId"
                              value={finding.id}
                            />
                            <label>
                              Estado
                              <select
                                key={`${finding.id}:${finding.status}`}
                                name="status"
                                defaultValue={finding.status}
                                aria-label="Estado del hallazgo"
                              >
                                {FINDING_STATUSES.map((status) => (
                                  <option key={status} value={status}>
                                    {STATUS_LABELS[status]}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className="is-wide">
                              Motivo (opcional)
                              <input
                                name="reason"
                                aria-label="Motivo del cambio de estado (opcional)"
                                maxLength={2000}
                              />
                            </label>
                            <button type="submit">Guardar estado</button>
                          </form>
                          {requestable ? (
                            <form
                              action={requestFindingAction}
                              className="form-line"
                            >
                              <input
                                type="hidden"
                                name="findingId"
                                value={finding.id}
                              />
                              <input
                                type="hidden"
                                name="action"
                                value={finding.proposed_action ?? ""}
                              />
                              <label className="is-wide">
                                Motivo de la solicitud
                                <input name="reason" maxLength={2000} />
                              </label>
                              <button type="submit">{action.button}</button>
                              <p className="muted">
                                Solo deja constancia de la petición en el
                                hallazgo. Alguien tiene que hacer el trabajo.
                              </p>
                            </form>
                          ) : null}
                        </div>
                      </details>
                      <TechDetails
                        items={[
                          ["Código", finding.code],
                          ["Mensaje original", finding.summary],
                          [
                            "Comprobación",
                            `${finding.detector} ${finding.detector_version}`,
                          ],
                          ["Tema", finding.category],
                          ["Acción propuesta", finding.proposed_action],
                          ["Hallazgo", finding.id],
                          ["Ejecución", finding.run_id],
                          ["Afecta a", finding.target_ids.join(", ")],
                          ["Evidencias", finding.evidence_ids.join(", ")],
                          [
                            "Conjuntos de apoyo",
                            finding.support_set_ids.join(", "),
                          ],
                          ["Primera vez", dateTimeLabel(finding.first_seen_at)],
                          [
                            "Resuelto el",
                            finding.resolved_at
                              ? dateTimeLabel(finding.resolved_at)
                              : null,
                          ],
                        ]}
                      />
                    </>
                  }
                />
              );
            })}
          </Rows>
        ) : filtered ? (
          <Empty>Ningún hallazgo cumple esos filtros.</Empty>
        ) : (
          <Empty>
            {runs.length
              ? "Las comprobaciones no han encontrado problemas."
              : "Todavía no se ha comprobado esta base. Pulsa «Comprobar ahora»."}
          </Empty>
        )}
      </Section>

      <Section id="assurance-runs" title="Comprobaciones realizadas">
        {runs.length ? (
          <RunTable runs={runs.slice(0, RUNS_SHOWN)} />
        ) : (
          <Empty>Todavía no se ha hecho ninguna en esta base.</Empty>
        )}
        {runs.length > RUNS_SHOWN ? (
          <details className="tech">
            <summary>Ver {runs.length - RUNS_SHOWN} anteriores</summary>
            <RunTable runs={runs.slice(RUNS_SHOWN)} />
          </details>
        ) : null}
        <TechDetails
          summary="Cómo se tratan los hallazgos"
          items={[
            ["Autoridad", capabilities.findingAuthority],
            ["Contenido externo", capabilities.externalContentTrust],
            ["Clave de la base", selected.vault_key],
          ]}
        />
        {runs.length ? (
          <TechDetails summary="Identificadores de las comprobaciones">
            <table className="stack-table">
              <thead>
                <tr>
                  <th>Ejecución</th>
                  <th>Origen y estado</th>
                  <th>Qué se comprobó</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((run) => (
                  <tr key={run.id}>
                    <td data-label="Ejecución">
                      <code>{run.id}</code>
                    </td>
                    <td data-label="Origen y estado">
                      <code>
                        {run.trigger} {run.status}
                      </code>
                    </td>
                    <td data-label="Qué se comprobó">
                      <code>{run.detectors.join(", ")}</code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TechDetails>
        ) : null}
      </Section>
    </main>
  );
}

function RunTable({ runs }: { runs: AssuranceRun[] }) {
  return (
    <table className="stack-table">
      <thead>
        <tr>
          <th>Cuándo</th>
          <th>Por qué</th>
          <th>Estado</th>
          <th>Terminó</th>
          <th>Comprobaciones</th>
        </tr>
      </thead>
      <tbody>
        {runs.map((run) => {
          const [label, tone] = RUN_STATUS[run.status] ?? [
            run.status,
            "quiet" as const,
          ];
          const waits =
            ["PENDING", "RUNNING"].includes(run.status) &&
            run.next_attempt_at &&
            new Date(run.next_attempt_at) > new Date();
          return (
            <tr key={run.id}>
              <td data-label="Cuándo">{dateTimeLabel(run.created_at)}</td>
              <td data-label="Por qué">{wording(RUN_TRIGGER, run.trigger)}</td>
              <td data-label="Estado">
                <Status tone={tone}>{label}</Status>
                {run.attempts > 1 ? (
                  <>
                    <br />
                    <small>
                      Intento {run.attempts} de {run.max_attempts}
                    </small>
                  </>
                ) : null}
                {waits ? (
                  <>
                    <br />
                    <small>
                      Próximo intento el {dateTimeLabel(run.next_attempt_at)}
                    </small>
                  </>
                ) : null}
              </td>
              <td data-label="Terminó">
                {run.completed_at
                  ? dateTimeLabel(run.completed_at)
                  : "Todavía no"}
              </td>
              <td data-label="Comprobaciones">{run.detectors.length}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
