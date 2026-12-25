import { NoBase } from "../../components/no-base";
import { t } from "../../../lib/i18n";
import { Help } from "../../components/help";
import { Drawer } from "../../components/drawer";
import Link from "next/link";
import { akp, akpOptional, akpVaults } from "../../../lib/api";
import {
  ACTION_INFO,
  DECISION_LABELS,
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
  Row,
  Rows,
  Section,
  TechDetails,
} from "../../components/ui";
import { BaseSwitcher } from "../base-switcher";
import { ExceptionForm } from "./exception-form";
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
        <NoBase scene="gate" />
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
        actions={
          <BaseSwitcher
            bases={vaults}
            selected={selected}
            path="/admin/team-policies"
          />
        }
        state={
          view ? (
            <span>
              {changed
                ? t`${changed} ${changed === 1 ? t("política cambiada") : t("políticas cambiadas")} respecto al valor por defecto`
                : t("Todas con su valor por defecto")}
            </span>
          ) : null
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
          <div className="policies">
            {GROUPS.map((group) => (
              <section
                key={group}
                className="box"
                aria-labelledby={`group-${group}`}
              >
                <div className="policy-head">
                  <h2 id={`group-${group}`}>{GROUP_LABELS[group]}</h2>
                  {DECISIONS.map((decision) => (
                    <span key={decision} aria-hidden="true">
                      {DECISION_LABELS[decision]}
                    </span>
                  ))}
                </div>
                {view.actions
                  .filter((action) => action.group === group)
                  .map((action) => (
                    <PolicyRow
                      key={`${action.action}:${action.effectiveDecision}`}
                      action={action}
                      spaceId={view.spaceId}
                      vaultId={selected.id}
                    />
                  ))}
              </section>
            ))}
          </div>

          {view.agents.length || view.agentRules.length ? (
            <Section
              id="agent-rules"
              title={t("Excepciones para un agente")}
              help={t("Valen por encima de lo que dice la tabla.")}
              action={
                view.agents.length ? (
                  <Drawer
                    label={t("Nueva excepción")}
                    icon="add"
                    className="button"
                  >
                    <ExceptionForm
                      spaceId={view.spaceId}
                      vaultId={selected.id}
                      agents={view.agents}
                      actions={view.actions
                        .filter(({ perAgent }) => perAgent)
                        .map(({ action, scope, decisions }) => ({
                          action,
                          scope,
                          decisions,
                          label: ACTION_INFO[action]?.label ?? action,
                        }))}
                    />
                  </Drawer>
                ) : null
              }
            >
              {view.agentRules.length ? (
                <Rows>
                  {view.agentRules.map((rule) => (
                    <Row
                      key={`${rule.agentPrincipalId}:${rule.action}`}
                      title={
                        view.agents.find(
                          ({ id }) => id === rule.agentPrincipalId,
                        )?.displayName ??
                        t`Agente ${rule.agentPrincipalId.slice(0, 8)}, ya revocado`
                      }
                      meta={[ACTION_INFO[rule.action]?.label ?? rule.action]}
                      status={DECISION_LABELS[rule.decision]}
                      action={
                        <form action={resetTeamPolicy}>
                          <Scope
                            action={view.actions.find(
                              ({ action }) => action === rule.action,
                            )!}
                            spaceId={view.spaceId}
                            vaultId={selected.id}
                            agentPrincipalId={rule.agentPrincipalId}
                          />
                          <button type="submit">{t("Quitar la regla")}</button>
                        </form>
                      }
                    />
                  ))}
                </Rows>
              ) : (
                <p className="muted">{t("Ninguna.")}</p>
              )}
            </Section>
          ) : null}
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
        </>
      )}
    </main>
  );
}

const DECISIONS: readonly Decision[] = ["ALLOW", "REQUIRE_APPROVAL", "DENY"];

/** Which rule a form is about. */
function Scope({
  action,
  spaceId,
  vaultId,
  agentPrincipalId = "",
}: {
  action: GovernedActionView;
  spaceId: string;
  vaultId: string;
  agentPrincipalId?: string;
}) {
  return (
    <>
      <input type="hidden" name="spaceId" value={spaceId} />
      <input type="hidden" name="vaultId" value={vaultId} />
      <input type="hidden" name="scope" value={action.scope} />
      <input type="hidden" name="action" value={action.action} />
      <input type="hidden" name="agentPrincipalId" value={agentPrincipalId} />
    </>
  );
}

/** One action across the table: allowed, asked for, or not at all. */
function PolicyRow({
  action,
  spaceId,
  vaultId,
}: {
  action: GovernedActionView;
  spaceId: string;
  vaultId: string;
}) {
  const info = ACTION_INFO[action.action];
  const providers = providersLabel(action.providers);
  const label = info?.label ?? action.action;
  return (
    <form
      action={saveTeamPolicy}
      className="policy"
      role="group"
      aria-label={label}
    >
      <Scope action={action} spaceId={spaceId} vaultId={vaultId} />
      <div>
        <div className="with-help">
          <h3>{label}</h3>
          <Help about={label}>
            {info?.description}
            {providers ? t` Vale para ${providers}.` : ""}
          </Help>
        </div>
        {action.currentDecision ? (
          <p className="muted">
            {t`Cambiada; por defecto, ${DECISION_LABELS[action.defaultDecision].toLowerCase()}`}
          </p>
        ) : null}
        {/* What it means, at the moment another answer is chosen. */}
        {info?.risk || info?.denyWarning ? (
          <p className="policy-risk" role="status">
            <strong>
              {info.risk ? t("Si la relajas:") : t("Antes de denegarla:")}
            </strong>{" "}
            {info.risk || info.denyWarning}
          </p>
        ) : null}
        {action.action === "PERSON_TOKEN_GOVERNANCE" ? (
          <label className="policy-risk-ack">
            <input type="checkbox" name="acknowledgeRisk" value="yes" />
            {t("Entiendo el riesgo de permitirlo")}
          </label>
        ) : null}
      </div>
      {DECISIONS.map((decision) =>
        action.decisions.includes(decision) ? (
          <label key={decision}>
            <input
              type="radio"
              name="decision"
              value={decision}
              defaultChecked={decision === action.effectiveDecision}
              data-now={decision === action.effectiveDecision || undefined}
            />
            <span>{DECISION_LABELS[decision]}</span>
          </label>
        ) : (
          <span key={decision} className="policy-none" />
        ),
      )}
      <div className="policy-end">
        <button type="submit" className="button-primary policy-save">
          {t("Guardar")}
        </button>
        {action.currentDecision ? (
          <button type="submit" formAction={resetTeamPolicy}>
            {t("Volver al valor por defecto")}
          </button>
        ) : null}
      </div>
    </form>
  );
}
