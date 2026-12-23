import { localized, t } from "../../lib/i18n";
export type OwnedAgent = {
  id: string;
  displayName: string;
  state: "ACTIVE" | "REVOKED";
  allowedActions: string[];
  sessionId: string;
  sessionPurpose: string | null;
  spaceId: string;
  vaultId: string;
  vaultName: string;
  createdAt: string;
  revokedAt: string | null;
  expiresAt: string | null;
};

export type IssuableSession = {
  id: string;
  purpose: string | null;
  spaceId: string;
  vaultId: string;
  vaultName: string;
  updatedAt: string;
};

export type OwnedAgentsResponse = {
  ownerUserId: string;
  agents: OwnedAgent[];
  sessions: IssuableSession[];
  allowedActions: string[];
  defaultActions: string[];
};

/** The result of issuing an agent from the console, shown once. */
export type IssueAgentState =
  | { phase: "IDLE" }
  | { phase: "ISSUED"; principalId: string; label: string; token: string }
  | { phase: "FAILED"; code: string; actions: string[] };

/** What each permission lets an agent do, for the form that grants it. */
export const AGENT_ACTION_LABELS: Record<string, string> = localized(() => ({
  "workspace:read": t("Leer la sesión"),
  "workspace:claim": t("Reservar trabajo"),
  "workspace:handoff": t("Traspasar trabajo"),
  "workspace:event:append": t("Registrar hallazgos"),
  "knowledge:read": t("Leer conocimiento"),
  "knowledge:propose": t("Proponer cambios"),
  "knowledge:review": t("Decidir revisiones (si la política lo permite)"),
  "tickets:write": t("Pedir acciones en tickets (según la política)"),
  "source:add": t("Añadir fuentes"),
  "model:serve": t("Hacer el trabajo de modelo de AKP"),
}));

/** The same permission inside a sentence such as "Puede leer la sesión". */
export function agentActionPhrase(action: string): string {
  const label = Object.hasOwn(AGENT_ACTION_LABELS, action)
    ? AGENT_ACTION_LABELS[action]!
    : null;
  return label ? label[0]!.toLowerCase() + label.slice(1) : action;
}

/** An agent past its date no longer works even if nobody revoked it. */
export function agentExpired(
  agent: Pick<OwnedAgent, "expiresAt">,
  now: number,
): boolean {
  return agent.expiresAt !== null && Date.parse(agent.expiresAt) <= now;
}
