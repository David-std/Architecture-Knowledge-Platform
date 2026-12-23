import { may, type SignedIn } from "../../../lib/permissions";
import { Field } from "../../components/field";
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
import { codeLabel, dateTimeLabel, relativeTime } from "../../../lib/labels";
import {
  Empty,
  PageHeader,
  Section,
  Status,
  TechDetails,
  type Tone,
} from "../../components/ui";
import { BaseSwitcher, NO_BASES } from "../base-switcher";
import { Pick } from "../pick-list";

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

const OPEN_STATES = ["OPEN", "ACKNOWLEDGED"];

const RUNS_SHOWN = 3;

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
    ver?: string;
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
        <PageHeader title="Controles de calidad" help={DESCRIPTION} />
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

  const [runResponse, findingResponse, capabilities, me] = await Promise.all([
    akp<{ runs: AssuranceRun[] }>(`/v1/assurance/runs?${runParams.toString()}`),
    akp<{ findings: AssuranceFinding[] }>(
      `/v1/assurance/findings?${findingParams.toString()}`,
    ),
    akp<Capabilities>("/v1/assurance/capabilities"),
    akp<SignedIn>("/v1/operator/me"),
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

  // Severity order from the API, so marking the first one as seen keeps it here.
  const groups = [
    {
      id: "findings-open",
      title: "Por resolver",
      items: findings.filter((finding) => OPEN_STATES.includes(finding.status)),
    },
    {
      id: "findings-closed",
      title: "Cerrados",
      items: findings.filter(
        (finding) => !OPEN_STATES.includes(finding.status),
      ),
    },
  ].filter((group) => group.items.length);
  const shown =
    findings.find((finding) => finding.id === query.ver) ?? groups[0]?.items[0];
  const here = (ver?: string) => {
    const params = new URLSearchParams({ vaultId: selected.id });
    for (const name of [
      "status",
      "severity",
      "category",
      "detector",
    ] as const) {
      const value = query[name];
      if (value) params.set(name, value);
    }
    if (ver) params.set("ver", ver);
    return `/admin/assurance?${params.toString()}`;
  };

  return (
    <main className="admin-page">
      <PageHeader
        title="Controles de calidad"
        help={DESCRIPTION}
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
          may(me, "admin", selected.space_id) ? (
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
          ) : null
        }
      />

      <div
        className={query.ver && shown ? "split is-reading" : "split"}
        aria-label="Hallazgos"
        role="group"
      >
        <div className="split-list">
          <details className="tech pick-filter" open={filtered}>
            <summary>{filtered ? "Filtros aplicados" : "Filtrar"}</summary>
            <form method="get" className="filter-grid">
              <input type="hidden" name="vaultId" value={selected.id} />
              <Field label="Estado">
                <select name="status" defaultValue={query.status ?? ""}>
                  <option value="">Todos</option>
                  {FINDING_STATUSES.map((status) => (
                    <option key={status} value={status}>
                      {STATUS_LABELS[status]}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Gravedad">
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
              </Field>
              <Field label="Comprobación">
                <select name="detector" defaultValue={query.detector ?? ""}>
                  <option value="">Todas</option>
                  {capabilities.implementedDetectors.map((detector) => (
                    <option key={detector} value={detector}>
                      {wording(DETECTOR_LABELS, detector)}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Tema">
                <select name="category" defaultValue={query.category ?? ""}>
                  <option value="">Todos</option>
                  {categories.map((category) => (
                    <option key={category} value={category}>
                      {wording(CATEGORY_LABELS, category)}
                    </option>
                  ))}
                </select>
              </Field>
              <button type="submit">Aplicar</button>
              {filtered ? (
                <Link href={`/admin/assurance?vaultId=${selected.id}`}>
                  Quitar filtros
                </Link>
              ) : null}
            </form>
          </details>
          {groups.map((group) => (
            <section key={group.id} aria-labelledby={group.id}>
              <h2 id={group.id}>
                {group.title} <span>{group.items.length}</span>
              </h2>
              <ul>
                {group.items.map((finding) => (
                  <Pick
                    key={finding.id}
                    href={here(finding.id)}
                    selected={finding.id === shown?.id}
                    title={describeFinding(finding.code, finding.summary).title}
                    about={subjectPath(finding)?.split("/").at(-1)}
                  >
                    <Status tone={FINDING_TONE[finding.severity] ?? "quiet"}>
                      {codeLabel(finding.severity)}
                    </Status>
                    {finding.status === "OPEN" ? null : (
                      <span>{STATUS_LABELS[finding.status]}</span>
                    )}
                    <time dateTime={finding.last_seen_at}>
                      {relativeTime(finding.last_seen_at)}
                    </time>
                  </Pick>
                ))}
              </ul>
            </section>
          ))}
          {findings.length ? null : (
            <Empty>
              {filtered
                ? "Ningún hallazgo cumple esos filtros."
                : runs.length
                  ? "Las comprobaciones no han encontrado problemas."
                  : "Todavía no se ha comprobado esta base. Pulsa «Comprobar ahora»."}
            </Empty>
          )}
        </div>
        {shown ? (
          <FindingView
            key={shown.id}
            finding={shown}
            back={here()}
            canCurate={may(me, "knowledge:curate", selected.space_id)}
            update={updateFinding}
            request={requestFindingAction}
          />
        ) : null}
      </div>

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
        <div className="page-reference">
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
        </div>
      </Section>
    </main>
  );
}

/** One finding read whole, with what can be done about it. */
function FindingView({
  finding,
  back,
  update,
  request,
  canCurate,
}: {
  canCurate: boolean;
  finding: AssuranceFinding;
  back: string;
  update: (formData: FormData) => Promise<void>;
  request: (formData: FormData) => Promise<void>;
}) {
  const about = describeFinding(finding.code, finding.summary);
  const path = subjectPath(finding);
  const action = finding.proposed_action
    ? FINDING_ACTIONS[finding.proposed_action]
    : undefined;
  const next = action?.next ?? finding.proposed_action;
  return (
    <section className="split-view" aria-labelledby="finding-title">
      <Link className="split-back" href={back}>
        Volver a la lista
      </Link>
      <div className="split-view-head">
        <div>
          <h2 id="finding-title">{about.title}</h2>
          {about.impact ? <p>{about.impact}</p> : null}
        </div>
      </div>
      <dl className="split-facts">
        <div>
          <dt>Estado</dt>
          <dd>
            <strong>{STATUS_LABELS[finding.status] ?? finding.status}</strong>
          </dd>
        </div>
        <div>
          <dt>Gravedad</dt>
          <dd>
            <Status tone={FINDING_TONE[finding.severity] ?? "quiet"}>
              {codeLabel(finding.severity)}
            </Status>
          </dd>
        </div>
        <div>
          <dt>Detectado por última vez</dt>
          <dd>{dateTimeLabel(finding.last_seen_at)}</dd>
        </div>
        {path ? (
          <div>
            <dt>Documento</dt>
            <dd>
              <code>{path}</code>
            </dd>
          </div>
        ) : null}
      </dl>
      {next ? (
        <>
          <h3>Qué hacer</h3>
          <p className="finding-next">{next}</p>
          {canCurate &&
          action?.button &&
          OPEN_STATES.includes(finding.status) ? (
            <details>
              <summary>{action.button}</summary>
              <form action={request} className="form-line">
                <input type="hidden" name="findingId" value={finding.id} />
                <input
                  type="hidden"
                  name="action"
                  value={finding.proposed_action ?? ""}
                />
                <Field label="Motivo de la solicitud" className="is-wide">
                  <input name="reason" maxLength={2000} />
                </Field>
                <button type="submit">Dejar constancia</button>
                <p className="muted">Queda anotado para que alguien lo haga.</p>
              </form>
            </details>
          ) : null}
        </>
      ) : null}
      {canCurate ? (
        <>
          <h3>Gestionar</h3>
          <form action={update} className="form-line">
            <input type="hidden" name="findingId" value={finding.id} />
            <Field label="Estado">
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
            </Field>
            <Field label="Motivo" optional className="is-wide">
              <input
                name="reason"
                aria-label="Motivo del cambio de estado (opcional)"
                maxLength={2000}
              />
            </Field>
            <button type="submit">Guardar estado</button>
          </form>
        </>
      ) : null}
      <TechDetails
        items={[
          ["Código", finding.code],
          ["Mensaje original", finding.summary],
          ["Comprobación", `${finding.detector} ${finding.detector_version}`],
          ["Tema", finding.category],
          ["Acción propuesta", finding.proposed_action],
          ["Hallazgo", finding.id],
          ["Ejecución", finding.run_id],
          ["Afecta a", finding.target_ids.join(", ")],
          ["Evidencias", finding.evidence_ids.join(", ")],
          ["Conjuntos de apoyo", finding.support_set_ids.join(", ")],
          ["Primera vez", dateTimeLabel(finding.first_seen_at)],
          [
            "Resuelto el",
            finding.resolved_at ? dateTimeLabel(finding.resolved_at) : null,
          ],
        ]}
      />
    </section>
  );
}

function RunTable({ runs }: { runs: AssuranceRun[] }) {
  return (
    <table className="data">
      <thead>
        <tr>
          <th>Cuándo</th>
          <th>Por qué</th>
          <th>Estado</th>
          <th className="is-number">Comprobaciones</th>
        </tr>
      </thead>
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
          <tbody key={run.id} className="item">
            <tr>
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
              <td data-label="Cuántas" className="is-number">
                {run.detectors.length}
              </td>
            </tr>
          </tbody>
        );
      })}
    </table>
  );
}
