/**
 * What retrieved knowledge an agent principal may receive.
 *
 * An agent acts on what it reads, so the knowledge base can set a floor for
 * agents (`settings.agents` in the vault's retrieval configuration): the
 * lowest trust tier they receive, and whether documents the source screening
 * flagged reach them at all. The floor is enforced here, on the server, for
 * Search, Context and Answer. A request may ask for stricter content, never
 * for looser content: a prompt planted in a retrieved document can make an
 * agent lower `minimumTrust` in its own request, but not below this floor.
 *
 * People are not subject to the floor; they see trust and screening on every
 * hit and citation and decide for themselves.
 */
import {
  documentScreenings,
  readDocumentTrustTiers,
  type Postgres,
} from "@akp/postgres";
import type { VaultRetrievalSettings } from "@akp/contracts";
import type { Actor } from "./auth.js";
import { loadVaultRetrievalSettings } from "./routes/retrieval-settings.js";

export type TrustTier =
  "UNVERIFIED" | "MACHINE_SUPPORTED" | "HUMAN_REVIEWED" | "ATTESTED";
export type FlaggedSourcesPolicy = "WARN" | "EXCLUDE";

const TRUST_ORDER: readonly TrustTier[] = [
  "UNVERIFIED",
  "MACHINE_SUPPORTED",
  "HUMAN_REVIEWED",
  "ATTESTED",
];

export interface AgentContentFloor {
  minimumTrust?: TrustTier;
  flaggedSources: FlaggedSourcesPolicy;
}

/**
 * Agents never receive flagged documents unless the knowledge base allows it
 * explicitly; there is no trust floor unless the knowledge base sets one.
 */
export const DEFAULT_AGENT_FLAGGED_SOURCES: FlaggedSourcesPolicy = "EXCLUDE";

export function agentFloorFromSettings(
  settings: VaultRetrievalSettings,
): AgentContentFloor {
  return {
    ...(settings.agents?.minimumTrust
      ? { minimumTrust: settings.agents.minimumTrust }
      : {}),
    flaggedSources:
      settings.agents?.flaggedSources ?? DEFAULT_AGENT_FLAGGED_SOURCES,
  };
}

/** The floor for this caller, or null when the caller is not an agent. */
export async function agentContentFloor(
  db: Postgres,
  actor: Pick<Actor, "principalKind" | "principalVaultId">,
): Promise<AgentContentFloor | null> {
  if (actor.principalKind !== "AGENT_PROCESS") return null;
  // Agent principals are bound to one vault; without it nothing is returned
  // anyway, so the strictest floor is the safe reading.
  if (!actor.principalVaultId)
    return { minimumTrust: "ATTESTED", flaggedSources: "EXCLUDE" };
  return agentFloorFromSettings(
    await loadVaultRetrievalSettings(db, actor.principalVaultId),
  );
}

/** Whether a document's trust tier meets a floor (no floor admits all). */
export function meetsTrustFloor(
  trust: string,
  floor: TrustTier | undefined,
): boolean {
  if (!floor) return true;
  const rank = TRUST_ORDER.indexOf(trust as TrustTier);
  return rank >= TRUST_ORDER.indexOf(floor);
}

/**
 * Which of these documents the caller may be given. An agent gets none that
 * its floor leaves out of Search, whatever route it asks through; for anybody
 * else all of them stand, and the route's own access check decides.
 */
export async function withinAgentFloor(
  db: Postgres,
  actor: Pick<Actor, "principalKind" | "principalVaultId">,
  documentIds: readonly string[],
): Promise<ReadonlySet<string>> {
  const ids = [...new Set(documentIds)];
  const floor = await agentContentFloor(db, actor);
  if (!floor || !ids.length) return new Set(ids);
  const [tiers, screenings] = await Promise.all([
    readDocumentTrustTiers(db, ids),
    floor.flaggedSources === "EXCLUDE"
      ? documentScreenings(db, ids)
      : Promise.resolve(null),
  ]);
  return new Set(
    ids.filter(
      (id) =>
        tiers.has(id) &&
        meetsTrustFloor(tiers.get(id)!, floor.minimumTrust) &&
        screenings?.get(id)?.outcome !== "FLAGGED",
    ),
  );
}

/** The stricter of a requested trust tier and a floor. */
export function raiseTrust(
  requested: TrustTier | undefined,
  floor: TrustTier | undefined,
): { minimumTrust: TrustTier | undefined; raised: boolean } {
  if (!floor) return { minimumTrust: requested, raised: false };
  if (!requested || TRUST_ORDER.indexOf(requested) < TRUST_ORDER.indexOf(floor))
    return { minimumTrust: floor, raised: true };
  return { minimumTrust: requested, raised: false };
}

/** EXCLUDE wins over WARN, whoever asks for it. */
export function stricterFlaggedSources(
  requested: FlaggedSourcesPolicy | undefined,
  floor: FlaggedSourcesPolicy | undefined,
): FlaggedSourcesPolicy {
  return requested === "EXCLUDE" || floor === "EXCLUDE" ? "EXCLUDE" : "WARN";
}

export const AGENT_TRUST_FLOOR_APPLIED = "AGENT_TRUST_FLOOR_APPLIED";
export const FLAGGED_SOURCES_EXCLUDED = "FLAGGED_SOURCES_EXCLUDED";
