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

/** Spanish labels for the agent actions a member can grant. */
export const AGENT_ACTION_LABELS: Record<string, string> = {
  "workspace:read": "Leer la sesión",
  "workspace:claim": "Reclamar trabajo",
  "workspace:handoff": "Traspasar trabajo",
  "workspace:event:append": "Registrar hallazgos",
  "knowledge:read": "Leer conocimiento",
  "knowledge:propose": "Proponer cambios",
  "knowledge:review": "Decidir revisiones (si la política lo permite)",
  "tickets:write": "Pedir acciones en tickets (según la política)",
};
