import { locale, t } from "./i18n";
/** The owner fields of an agent credential in the team projection. */
export interface OwnedAgentCredential {
  principalKind: string;
  ownerUserId: string | null;
  ownerEmail: string | null;
  ownerDisplayName: string | null;
}

export interface AgentOwnerGroup<T extends OwnedAgentCredential> {
  ownerUserId: string;
  ownerName: string;
  ownerEmail: string | null;
  agents: T[];
}

/**
 * Agent credentials grouped by the member who owns them, owners sorted by
 * name. Credentials of other principal kinds are left out.
 */
export function agentsByOwner<T extends OwnedAgentCredential>(
  credentials: readonly T[],
): AgentOwnerGroup<T>[] {
  const groups = new Map<string, AgentOwnerGroup<T>>();
  for (const credential of credentials) {
    if (credential.principalKind !== "AGENT_PROCESS") continue;
    const ownerUserId = credential.ownerUserId ?? "";
    const group = groups.get(ownerUserId) ?? {
      ownerUserId,
      ownerName:
        credential.ownerDisplayName ??
        credential.ownerEmail ??
        t("Sin propietario"),
      ownerEmail: credential.ownerEmail,
      agents: [],
    };
    group.agents.push(credential);
    groups.set(ownerUserId, group);
  }
  return [...groups.values()].sort((left, right) =>
    left.ownerName.localeCompare(right.ownerName, locale()),
  );
}

/**
 * The latest entry of each assistant of a person in a base, and apart the
 * rest: a program that signs in often leaves many, and is one.
 */
export function latestOfEach<
  T extends {
    ownerUserId: string | null;
    vaultId: string | null;
    principalName: string;
    createdAt: string;
  },
>(agents: readonly T[]): { latest: T[]; earlier: T[] } {
  const seen = new Set<string>();
  const latest: T[] = [];
  const earlier: T[] = [];
  for (const agent of [...agents].sort((left, right) =>
    right.createdAt.localeCompare(left.createdAt),
  )) {
    const one = JSON.stringify([
      agent.ownerUserId,
      agent.vaultId,
      agent.principalName,
    ]);
    (seen.has(one) ? earlier : latest).push(agent);
    seen.add(one);
  }
  return { latest, earlier };
}
