import { t } from "../../../lib/i18n";
import { Help } from "../../components/help";
import { Field } from "../../components/field";
import Link from "next/link";
import { akp, akpOptional, akpVaults } from "../../../lib/api";
import {
  ACTION_INFO,
  DECISION_LABELS,
  FIXED_RULE_INFO,
  GROUP_LABELS,
  policyResult,
  providersLabel,
  type Decision,
  type GovernedActionView,
  type TeamPoliciesView,
} from "../../../lib/team-policies";
import {
  Empty,
  Notice,
  PageHeader,
  Section,
  TechDetails,
} from "../../components/ui";
import { BaseSwitcher, NO_BASES } from "../base-switcher";
import { resetTeamPolicy, saveAgentLifetime, saveTeamPolicy } from "./actions";

type Vault = { id: string; space_id: string; vault_key: string; name: string };

const GROUPS = [
  "SOURCES",
  "REVIEW",
  "TICKET_WRITE_BACK",
  "CREDENTIALS",
] as const;

const DESCRIPTION = () =>
  t(
    "Qué pueden hacer los agentes sin que intervenga una persona, y si alguien puede aprobar lo que escribió.",
  );

/** Every governed action with its setting, its default and its risk. */
export default async function TeamPoliciesPage({
  searchParams,
}: {
  searchParams: Promise<{ vaultId?: string; result?: string }>;
}) {
  const query = await searchParams;
  const { vaults } = await akpVaults<Vault>();
  const selected =
    vaults.find((vault) => vault.id === query.vaultId) ?? vaults[0];
  if (!selected) {
    return (
      <main className="admin-page">
        <PageHeader title={t("Políticas del equipo")} help={DESCRIPTION()} />
        <Empty>{NO_BASES()}</Empty>
      </main>
    );
  }
  let view: TeamPoliciesView | null = null;
  let unavailable = "";
  try {
    view = await akp<TeamPoliciesView>(
      `/v1/team-policies?spaceId=${encodeURIComponent(selected.space_id)}&vaultId=${encodeURIComponent(selected.id)}`,
    );
  } catch (error) {
    unavailable = error instanceof Error ? error.message : "REQUEST_FAILED";
  }
  const lifetime = await akpOptional<{ days: number }>(
    `/v1/spaces/${encodeURIComponent(selected.space_id)}/agent-lifetime`,
  );
  const result = query.result ? policyResult(query.result) : null;
  const changed =
    view?.actions.filter((action) => action.currentDecision !== null).length ??
    0;

  return (
    <main className="admin-page">
      <PageHeader
        title={t("Políticas del equipo")}
        help={DESCRIPTION()}
        state={
          <>
            <BaseSwitcher
              bases={vaults}
              selected={selected}
              path="/admin/team-policies"
            />
            {view ? (
              <span>
                {changed
                  ? t`${changed} ${changed === 1 ? t("política cambiada") : t("políticas cambiadas")} respecto al valor por defecto`
                  : t("Todas con su valor por defecto")}
              </span>
            ) : null}
          </>
        }
      />
      {result ? (
        <Notice tone={result.ok ? "ok" : "critical"} role="status">
          <p>{result.text}</p>
        </Notice>
      ) : null}
      {!view ? (
        <>
          <Empty>
            {t(
              "Solo quien administra todo el espacio y esta base puede ver y cambiar sus políticas.",
            )}
          </Empty>
          <TechDetails items={[[t("Respuesta"), unavailable]]} />
        </>
      ) : (
        <>
          {GROUPS.map((group) => (
            <Section
              key={group}
              id={`group-${group}`}
              title={GROUP_LABELS[group]}
            >
              {view.actions
                .filter((action) => action.group === group)
                .map((action) => (
                  <ActionCard
                    key={action.action}
                    action={action}
                    view={view}
                    vaultId={selected.id}
                  />
                ))}
            </Section>
          ))}
          <Section
            id="agent-lifetime"
            title={t("Cuánto dura un agente sin usarse")}
            help={t(
              "Vale para todo el espacio. Cada persona puede elegir menos al conectar una aplicación, nunca más.",
            )}
          >
            <form action={saveAgentLifetime} className="lifetime-form">
              <input type="hidden" name="vaultId" value={selected.id} />
              <input type="hidden" name="spaceId" value={selected.space_id} />
              <select
                name="days"
                aria-label={t("Máximo")}
                defaultValue={String(lifetime?.days ?? 365)}
              >
                {[...new Set([1, 7, 30, 90, 180, 365, lifetime?.days ?? 365])]
                  .sort((left, right) => left - right)
                  .map((days) => (
                    <option key={days} value={days}>
                      {days === 1 ? t("1 día") : t`${days} días`}
                    </option>
                  ))}
              </select>
              <button type="submit">{t("Guardar")}</button>
            </form>
          </Section>
          <Section
            id="fixed-rules"
            title={t("Reglas fijas")}
            help={t("Ninguna política las cambia.")}
          >
            <dl className="facts">
              {view.fixedRules.map((rule) => (
                <div key={rule.code} style={{ display: "contents" }}>
                  <dt>{FIXED_RULE_INFO[rule.code]?.label ?? rule.code}</dt>
                  <dd>
                    {FIXED_RULE_INFO[rule.code]?.description ??
                      rule.description}
                  </dd>
                </div>
              ))}
            </dl>
          </Section>
        </>
      )}
    </main>
  );
}

function ActionCard({
  action,
  view,
  vaultId,
}: {
  action: GovernedActionView;
  view: TeamPoliciesView;
  vaultId: string;
}) {
  const info = ACTION_INFO[action.action];
  const agentRules = view.agentRules.filter(
    (rule) => rule.action === action.action,
  );
  const agentName = (id: string) =>
    view.agents.find((agent) => agent.id === id)?.displayName ??
    t`Agente ${id.slice(0, 8)}, ya revocado`;
  const providers = providersLabel(action.providers);
  const warning = info?.risk.startsWith("ADVERTENCIA");
  return (
    <article className="card setting policy">
      <div>
        <div className="with-help">
          <h3>{info?.label ?? action.action}</h3>
          <Help about={info?.label ?? action.action}>
            {info?.description}
            {providers ? t` Vale para ${providers}.` : ""}
          </Help>
        </div>
        {info?.risk && warning ? (
          <Notice tone="attention">
            <p>{info.risk}</p>
          </Notice>
        ) : info?.risk ? (
          <p className="policy-risk">
            {t("Si la relajas, ")}
            {info.risk}
          </p>
        ) : null}
        {info?.denyWarning ? (
          <Notice tone="attention">
            <p>
              <strong>{t("Antes de denegarla:")}</strong> {info.denyWarning}
            </p>
          </Notice>
        ) : null}
      </div>
      <div className="policy-control">
        <p className="policy-state">
          {t("Ajuste actual:")}{" "}
          <strong>{DECISION_LABELS[action.effectiveDecision]}</strong>
          {action.currentDecision
            ? t`. Por defecto sería ${DECISION_LABELS[action.defaultDecision].toLowerCase()}.`
            : t(" (por defecto)")}
        </p>
        <PolicyForm
          action={action}
          spaceId={view.spaceId}
          vaultId={vaultId}
          current={action.effectiveDecision}
          stored={action.currentDecision !== null}
        />
        {action.perAgent ? (
          <details open={agentRules.length > 0}>
            <summary>
              {agentRules.length
                ? t`Reglas de agentes concretos (${agentRules.length})`
                : t("Otra regla para un agente")}
            </summary>
            {agentRules.map((rule) => (
              <div key={rule.agentPrincipalId} className="policy-agent">
                <p>
                  {agentName(rule.agentPrincipalId)}:{" "}
                  <strong>{DECISION_LABELS[rule.decision]}</strong>
                </p>
                <PolicyForm
                  action={action}
                  spaceId={view.spaceId}
                  vaultId={vaultId}
                  agentPrincipalId={rule.agentPrincipalId}
                  current={rule.decision}
                  stored
                />
              </div>
            ))}
            {view.agents.length ? (
              <PolicyForm
                action={action}
                spaceId={view.spaceId}
                vaultId={vaultId}
                agents={view.agents.filter(
                  (agent) =>
                    !agentRules.some(
                      (rule) => rule.agentPrincipalId === agent.id,
                    ),
                )}
                current={action.effectiveDecision}
                stored={false}
              />
            ) : (
              <p className="muted">
                {t("Esta base no tiene agentes activos.")}
              </p>
            )}
          </details>
        ) : null}
      </div>
    </article>
  );
}

function PolicyForm({
  action,
  spaceId,
  vaultId,
  agentPrincipalId,
  agents,
  current,
  stored,
}: {
  action: GovernedActionView;
  spaceId: string;
  vaultId: string;
  agentPrincipalId?: string;
  agents?: TeamPoliciesView["agents"];
  current: Decision;
  stored: boolean;
}) {
  if (agents && !agents.length) return null;
  return (
    <form action={saveTeamPolicy} className="form-line">
      <input type="hidden" name="spaceId" value={spaceId} />
      <input type="hidden" name="vaultId" value={vaultId} />
      <input type="hidden" name="scope" value={action.scope} />
      <input type="hidden" name="action" value={action.action} />
      {agents ? (
        <Field label={t("Agente")}>
          <select name="agentPrincipalId" required defaultValue="">
            <option value="" disabled>
              {t("Elige un agente")}
            </option>
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.displayName}
              </option>
            ))}
          </select>
        </Field>
      ) : (
        <input
          type="hidden"
          name="agentPrincipalId"
          value={agentPrincipalId ?? ""}
        />
      )}
      <label>
        <span className="visually-hidden">{t("Decisión")}</span>
        <select name="decision" defaultValue={current}>
          {action.decisions.map((decision) => (
            <option key={decision} value={decision}>
              {DECISION_LABELS[decision]}
            </option>
          ))}
        </select>
      </label>
      {action.action === "PERSON_TOKEN_GOVERNANCE" ? (
        <label className="policy-risk-ack">
          <input type="checkbox" name="acknowledgeRisk" value="yes" />
          {t(" Entiendo el riesgo de permitirlo")}
        </label>
      ) : null}
      <button type="submit">{t("Guardar")}</button>
      {stored ? (
        <button type="submit" formAction={resetTeamPolicy}>
          {agentPrincipalId
            ? t("Quitar la regla")
            : t("Volver al valor por defecto")}
        </button>
      ) : null}
    </form>
  );
}
