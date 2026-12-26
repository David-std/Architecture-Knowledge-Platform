import { NoBase } from "../../components/no-base";
import { localized, t } from "../../../lib/i18n";
import { may, type SignedIn } from "../../../lib/permissions";
import { Field } from "../../components/field";
import { randomUUID } from "node:crypto";
import Link from "next/link";
import { revalidatePath } from "next/cache";
import { akp, akpVaults } from "../../../lib/api";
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
import { BaseSwitcher } from "../base-switcher";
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

const STATUS_LABELS: Record<AssuranceFinding["status"], string> = localized(
  () => ({
    OPEN: t("Abierto"),
    ACKNOWLEDGED: t("Visto"),
    RESOLVED: t("Resuelto"),
    FALSE_POSITIVE: t("Falso positivo"),
  }),
);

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

const RUN_STATUS: Readonly<Record<string, [string, Tone]>> = localized(() => ({
  PENDING: [t("En cola"), "quiet"],
  RUNNING: [t("En curso"), "quiet"],
  COMPLETED: [t("Terminada"), "ok"],
  FAILED: [t("Falló"), "critical"],
  CANCELLED: [t("Cancelada"), "quiet"],
}));

const OPEN_STATES = ["OPEN", "ACKNOWLEDGED"];

const RUNS_SHOWN = 3;

const DESCRIPTION = () =>
  t(
    "Comprobaciones automáticas que buscan problemas en el conocimiento. Solo avisan: no cambian lo aprobado.",
  );

/** The document a finding is about, when the detector recorded its path. */
const subjectPath = (finding: AssuranceFinding): string | null =>
  typeof finding.metadata?.path === "string" ? finding.metadata.path : null;

/** The same problem in several documents, once, at its first place. */
function alike(findings: readonly AssuranceFinding[]) {
  const groups = new Map<
    string,
    { title: string; items: AssuranceFinding[] }
  >();
  for (const finding of findings) {
    const { title } = describeFinding(finding.code, finding.summary);
    const key = subjectPath(finding) ? title : finding.id;
    const group = groups.get(key) ?? { title, items: [] };
    group.items.push(finding);
    groups.set(key, group);
  }
  return [...groups.values()];
}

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
  const vaultResponse = await akpVaults<Vault>();
  const selected =
    vaultResponse.vaults.find((vault) => vault.id === query.vaultId) ??
    vaultResponse.vaults[0];

  if (!selected) {
    return (
      <main className="admin-page">
        <PageHeader title={t("Controles de calidad")} help={DESCRIPTION()} />
        <NoBase scene="measure" />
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
      title: t("Por resolver"),
      items: findings.filter((finding) => OPEN_STATES.includes(finding.status)),
    },
    {
      id: "findings-closed",
      title: t("Cerrados"),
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

  // Under a shared title each one is told apart by its document.
  const pick = (finding: AssuranceFinding, grouped = false) => {
    const { title } = describeFinding(finding.code, finding.summary);
    const about = subjectPath(finding)?.split("/").at(-1);
    return (
      <Pick
        key={finding.id}
        href={here(finding.id)}
        selected={finding.id === shown?.id}
        title={grouped && about ? about : title}
        about={grouped ? undefined : about}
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
    );
  };

  return (
    <main className="admin-page">
      <PageHeader
        title={t("Controles de calidad")}
        help={DESCRIPTION()}
        state={
          <>
            {filtered ? null : (
              <Status tone={urgent ? "attention" : "ok"}>
                {urgent
                  ? `${urgent} ${urgent === 1 ? t("abierto de gravedad alta o crítica") : t("abiertos de gravedad alta o crítica")}`
                  : t("Nada grave abierto")}
              </Status>
            )}
            {runs[0] ? (
              <span>
                {t("Última comprobación el ")}
                {dateTimeLabel(runs[0].created_at)}
              </span>
            ) : null}
          </>
        }
        actions={
          <>
            <BaseSwitcher
              bases={vaultResponse.vaults}
              selected={selected}
              path="/admin/assurance"
            />
            {may(me, "admin", selected.space_id) ? (
              <form action={runAssurance}>
                <input type="hidden" name="spaceId" value={selected.space_id} />
                <input type="hidden" name="vaultId" value={selected.id} />
                <input
                  type="hidden"
                  name="idempotencyKey"
                  value={`web-assurance-${randomUUID()}`}
                />
                <button type="submit" className="button-primary">
                  {t("Comprobar ahora")}
                </button>
              </form>
            ) : null}
          </>
        }
      />

      <div
        className={query.ver && shown ? "split is-reading" : "split"}
        aria-label={t("Hallazgos")}
        role="group"
      >
        <div className="split-list">
          <details className="tech pick-filter" open={filtered}>
            <summary>
              {filtered ? t("Filtros aplicados") : t("Filtrar")}
            </summary>
            <form method="get" className="filter-grid">
              <input type="hidden" name="vaultId" value={selected.id} />
              <Field label={t("Estado")}>
                <select name="status" defaultValue={query.status ?? ""}>
                  <option value="">{t("Todos")}</option>
                  {FINDING_STATUSES.map((status) => (
                    <option key={status} value={status}>
                      {STATUS_LABELS[status]}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={t("Gravedad")}>
                <select name="severity" defaultValue={query.severity ?? ""}>
                  <option value="">{t("Todas")}</option>
                  {["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"].map(
                    (severity) => (
                      <option key={severity} value={severity}>
                        {codeLabel(severity)}
                      </option>
                    ),
                  )}
                </select>
              </Field>
              <Field label={t("Comprobación")}>
                <select name="detector" defaultValue={query.detector ?? ""}>
                  <option value="">{t("Todas")}</option>
                  {capabilities.implementedDetectors.map((detector) => (
                    <option key={detector} value={detector}>
                      {wording(DETECTOR_LABELS, detector)}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={t("Tema")}>
                <select name="category" defaultValue={query.category ?? ""}>
                  <option value="">{t("Todos")}</option>
                  {categories.map((category) => (
                    <option key={category} value={category}>
                      {wording(CATEGORY_LABELS, category)}
                    </option>
                  ))}
                </select>
              </Field>
              <button type="submit">{t("Aplicar")}</button>
              {filtered ? (
                <Link href={`/admin/assurance?vaultId=${selected.id}`}>
                  {t("Quitar filtros")}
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
                {alike(group.items).map(({ title, items }) =>
                  items.length > 1 ? (
                    <li key={title} className="pick-group">
                      <h3>
                        {title} <span>{items.length}</span>
                      </h3>
                      <ul>{items.map((finding) => pick(finding, true))}</ul>
                    </li>
                  ) : (
                    pick(items[0]!)
                  ),
                )}
              </ul>
            </section>
          ))}
          {findings.length ? null : (
            <Empty>
              {filtered
                ? t("Ningún hallazgo cumple esos filtros.")
                : runs.length
                  ? t("Las comprobaciones no han encontrado problemas.")
                  : t(
                      "Todavía no se ha comprobado esta base. Pulsa «Comprobar ahora».",
                    )}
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

      <Section id="assurance-runs" title={t("Comprobaciones realizadas")}>
        {runs.length ? (
          <RunTable runs={runs.slice(0, RUNS_SHOWN)} />
        ) : (
          <Empty>{t("Todavía no se ha hecho ninguna en esta base.")}</Empty>
        )}
        {runs.length > RUNS_SHOWN ? (
          <details className="tech">
            <summary>
              {t("Ver ")}
              {runs.length - RUNS_SHOWN}
              {t(" anteriores")}
            </summary>
            <RunTable runs={runs.slice(RUNS_SHOWN)} />
          </details>
        ) : null}
        <div className="page-reference">
          <TechDetails
            summary={t("Cómo se tratan los hallazgos")}
            items={[
              [t("Autoridad"), capabilities.findingAuthority],
              [t("Contenido externo"), capabilities.externalContentTrust],
              [t("Clave de la base"), selected.vault_key],
            ]}
          />
          {runs.length ? (
            <TechDetails summary={t("Identificadores de las comprobaciones")}>
              <table className="stack-table">
                <thead>
                  <tr>
                    <th>{t("Ejecución")}</th>
                    <th>{t("Origen y estado")}</th>
                    <th>{t("Qué se comprobó")}</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.map((run) => (
                    <tr key={run.id}>
                      <td data-label={t("Ejecución")}>
                        <code>{run.id}</code>
                      </td>
                      <td data-label={t("Origen y estado")}>
                        <code>
                          {run.trigger} {run.status}
                        </code>
                      </td>
                      <td data-label={t("Qué se comprobó")}>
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
        {t("Volver a la lista")}
      </Link>
      <div className="split-view-head">
        <div>
          <h2 id="finding-title">{about.title}</h2>
          {about.impact ? <p>{about.impact}</p> : null}
        </div>
      </div>
      <dl className="split-facts">
        <div>
          <dt>{t("Estado")}</dt>
          <dd>
            <strong>{STATUS_LABELS[finding.status] ?? finding.status}</strong>
          </dd>
        </div>
        <div>
          <dt>{t("Gravedad")}</dt>
          <dd>
            <Status tone={FINDING_TONE[finding.severity] ?? "quiet"}>
              {codeLabel(finding.severity)}
            </Status>
          </dd>
        </div>
        <div>
          <dt>{t("Detectado por última vez")}</dt>
          <dd>{dateTimeLabel(finding.last_seen_at)}</dd>
        </div>
        {path ? (
          <div>
            <dt>{t("Documento")}</dt>
            <dd>
              {finding.target_ids[0] ? (
                <Link
                  href={`/documents/${encodeURIComponent(finding.target_ids[0])}`}
                >
                  {path}
                </Link>
              ) : (
                <code>{path}</code>
              )}
            </dd>
          </div>
        ) : null}
      </dl>
      {next ? (
        <>
          <h3>{t("Qué hacer")}</h3>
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
                <Field label={t("Motivo de la solicitud")} className="is-wide">
                  <input name="reason" maxLength={2000} />
                </Field>
                <button type="submit">{t("Dejar constancia")}</button>
                <p className="muted">
                  {t("Queda anotado para que alguien lo haga.")}
                </p>
              </form>
            </details>
          ) : null}
        </>
      ) : null}
      {canCurate ? (
        <>
          <h3>{t("Gestionar")}</h3>
          <form action={update} className="form-line">
            <input type="hidden" name="findingId" value={finding.id} />
            <Field label={t("Estado")}>
              <select
                key={`${finding.id}:${finding.status}`}
                name="status"
                defaultValue={finding.status}
                aria-label={t("Estado del hallazgo")}
              >
                {FINDING_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {STATUS_LABELS[status]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t("Motivo")} optional className="is-wide">
              <input
                name="reason"
                aria-label={t("Motivo del cambio de estado (opcional)")}
                maxLength={2000}
              />
            </Field>
            <button type="submit">{t("Guardar estado")}</button>
          </form>
        </>
      ) : null}
      <TechDetails
        items={[
          [t("Código"), finding.code],
          [t("Mensaje original"), finding.summary],
          [
            t("Comprobación"),
            `${finding.detector} ${finding.detector_version}`,
          ],
          [t("Tema"), finding.category],
          [t("Acción propuesta"), finding.proposed_action],
          [t("Hallazgo"), finding.id],
          [t("Ejecución"), finding.run_id],
          [t("Afecta a"), finding.target_ids.join(", ")],
          [t("Evidencias"), finding.evidence_ids.join(", ")],
          [t("Conjuntos de apoyo"), finding.support_set_ids.join(", ")],
          [t("Primera vez"), dateTimeLabel(finding.first_seen_at)],
          [
            t("Resuelto el"),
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
          <th>{t("Cuándo")}</th>
          <th>{t("Por qué")}</th>
          <th>{t("Estado")}</th>
          <th className="is-number">{t("Comprobaciones")}</th>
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
              <td data-label={t("Cuándo")}>{dateTimeLabel(run.created_at)}</td>
              <td data-label={t("Por qué")}>
                {wording(RUN_TRIGGER, run.trigger)}
              </td>
              <td data-label={t("Estado")}>
                <Status tone={tone}>{label}</Status>
                {run.attempts > 1 ? (
                  <>
                    <br />
                    <small>
                      {t("Intento ")}
                      {run.attempts}
                      {t(" de ")}
                      {run.max_attempts}
                    </small>
                  </>
                ) : null}
                {waits ? (
                  <>
                    <br />
                    <small>
                      {t("Próximo intento el ")}
                      {dateTimeLabel(run.next_attempt_at)}
                    </small>
                  </>
                ) : null}
              </td>
              <td data-label={t("Cuántas")} className="is-number">
                {run.detectors.length}
              </td>
            </tr>
          </tbody>
        );
      })}
    </table>
  );
}
