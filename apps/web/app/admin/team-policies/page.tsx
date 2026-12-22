import Link from "next/link";
import { akp } from "../../../lib/api";
import {
  ACTION_INFO,
  DECISION_LABELS,
  FIXED_RULE_INFO,
  GROUP_LABELS,
  providersLabel,
  type Decision,
  type GovernedActionView,
  type TeamPoliciesView,
} from "../../../lib/team-policies";
import { resetTeamPolicy, saveTeamPolicy } from "./actions";

type Vault = { id: string; space_id: string; vault_key: string; name: string };

const GROUPS = ["TICKET_WRITE_BACK", "REVIEW", "CREDENTIALS"] as const;

/** Spanish admin page for every governed action, its setting and default. */
export default async function TeamPoliciesPage({
  searchParams,
}: {
  searchParams: Promise<{ vaultId?: string; result?: string }>;
}) {
  const query = await searchParams;
  const { vaults } = await akp<{ vaults: Vault[] }>("/v1/vaults");
  const selected =
    vaults.find((vault) => vault.id === query.vaultId) ?? vaults[0];
  if (!selected) {
    return (
      <main>
        <h1>Políticas del equipo</h1>
        <div className="card">No hay vaults visibles para esta identidad.</div>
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

  return (
    <main>
      <p className="muted">
        Qué pueden hacer los agentes sin una persona, y si una persona puede
        aprobar lo suyo, por vault y por agente
      </p>
      <h1>Políticas del equipo</h1>
      {query.result ? (
        <p className="card" role="status">
          Resultado: <code>{query.result}</code>
        </p>
      ) : null}
      <div className="card">
        <strong>Vault</strong>
        <p>
          {vaults.map((vault, index) => (
            <span key={vault.id}>
              {index > 0 ? " · " : ""}
              <Link
                href={`/admin/team-policies?vaultId=${vault.id}`}
                aria-current={vault.id === selected.id ? "page" : undefined}
              >
                {vault.name}
              </Link>
            </span>
          ))}
        </p>
        <p className="muted">
          AKP trae valores seguros por defecto; cada equipo decide cuáles relaja
          o endurece. Una regla de un agente gana a la del vault, y la del vault
          gana al valor por defecto. Cada cambio queda en la auditoría.
        </p>
      </div>
      {!view ? (
        <div className="card">
          Requiere permiso de administración sobre todo el espacio y el vault.{" "}
          <code>{unavailable.slice(0, 200)}</code>
        </div>
      ) : (
        <>
          {GROUPS.map((group) => (
            <section key={group} aria-labelledby={`group-${group}`}>
              <h2 id={`group-${group}`}>{GROUP_LABELS[group]}</h2>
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
            </section>
          ))}
          <section aria-labelledby="fixed-rules">
            <h2 id="fixed-rules">Reglas fijas</h2>
            <p className="muted">Ninguna política las cambia.</p>
            {view.fixedRules.map((rule) => (
              <div className="card" key={rule.code}>
                <strong>
                  {FIXED_RULE_INFO[rule.code]?.label ?? rule.code}
                </strong>
                <p>
                  {FIXED_RULE_INFO[rule.code]?.description ?? rule.description}
                </p>
              </div>
            ))}
          </section>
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
    `${id.slice(0, 8)} (revocado)`;
  return (
    <div className="card">
      <strong>{info?.label ?? action.action}</strong>{" "}
      <small>{providersLabel(action.providers)}</small>
      <p>{info?.description}</p>
      <p>
        Ajuste actual:{" "}
        <strong>{DECISION_LABELS[action.effectiveDecision]}</strong>
        {action.currentDecision ? "" : " (por defecto)"} · Valor por defecto:{" "}
        {DECISION_LABELS[action.defaultDecision]}
      </p>
      {info?.risk ? (
        <p className="muted">Riesgo al relajarla: {info.risk}</p>
      ) : null}
      {info?.denyWarning ? (
        <p role="note">
          <strong>Antes de denegarla:</strong> {info.denyWarning}
        </p>
      ) : null}
      <PolicyForm
        action={action}
        spaceId={view.spaceId}
        vaultId={vaultId}
        current={action.effectiveDecision}
        stored={action.currentDecision !== null}
      />
      {action.perAgent ? (
        <details open={agentRules.length > 0}>
          <summary>Por agente ({agentRules.length})</summary>
          {agentRules.map((rule) => (
            <div key={rule.agentPrincipalId}>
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
            <p className="muted">Este vault no tiene agentes activos.</p>
          )}
        </details>
      ) : null}
    </div>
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
    <form action={saveTeamPolicy}>
      <input type="hidden" name="spaceId" value={spaceId} />
      <input type="hidden" name="vaultId" value={vaultId} />
      <input type="hidden" name="scope" value={action.scope} />
      <input type="hidden" name="action" value={action.action} />
      {agents ? (
        <label>
          Agente{" "}
          <select name="agentPrincipalId" required defaultValue="">
            <option value="" disabled>
              Elige un agente
            </option>
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.displayName}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <input
          type="hidden"
          name="agentPrincipalId"
          value={agentPrincipalId ?? ""}
        />
      )}{" "}
      <label>
        Decisión{" "}
        <select name="decision" defaultValue={current}>
          {action.decisions.map((decision) => (
            <option key={decision} value={decision}>
              {DECISION_LABELS[decision]}
            </option>
          ))}
        </select>
      </label>{" "}
      {action.action === "PERSON_TOKEN_GOVERNANCE" ? (
        <label className="policy-risk-ack">
          <input type="checkbox" name="acknowledgeRisk" value="yes" /> Entiendo
          el riesgo de permitirlo
        </label>
      ) : null}{" "}
      <button type="submit">Guardar</button>{" "}
      {stored ? (
        <button type="submit" formAction={resetTeamPolicy}>
          {agentPrincipalId ? "Quitar la regla" : "Volver al valor por defecto"}
        </button>
      ) : null}
    </form>
  );
}
