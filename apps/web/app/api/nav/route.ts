import { NextResponse } from "next/server";
import { akpOptional, akpVaults } from "../../../lib/api";
import type { Organization } from "../../../lib/organizations";
import { reviewGroup } from "../../../lib/review-groups";
import { describeReview } from "../../../lib/review-title";

type OperatorMe = {
  actor: {
    email: string;
    roles: string[];
    memberships: Array<{ permissions: string[] }>;
  } | null;
};
type Review = {
  id: string;
  status: string;
  impact_manifest?: { sourceId?: unknown } | null;
  updated_at: string;
};
type Home = {
  activeSessions: Array<{
    id: string;
    purpose: string;
    active_participants: number;
    updated_at: string;
  }>;
};

type Team = {
  vaultMemberships?: Array<{
    vault_id: string;
    display_name: string;
    enabled: boolean;
  }>;
};
type Audit = {
  events: Array<{
    actor_id: string | null;
    principal_id: string | null;
    created_at: string;
  }>;
};

const HOUR = 3_600_000;
const AUDIT_LIMIT = 500;

/** Recorded actions per hour over the last day, oldest hour first. */
async function lastDay() {
  const audit = await akpOptional<Audit>(
    `/v1/audit-events?limit=${AUDIT_LIMIT}`,
  );
  if (!audit) return null;
  const now = Date.now();
  const hours = Array.from({ length: 24 }, () => 0);
  const actors = new Set<string>();
  let total = 0;
  for (const event of audit.events) {
    const age = Math.floor((now - Date.parse(event.created_at)) / HOUR);
    if (!(age >= 0 && age < 24)) continue;
    hours[23 - age]! += 1;
    total += 1;
    const actor = event.principal_id ?? event.actor_id;
    if (actor) actors.add(actor);
  }
  // The page of events may end inside the day: the count is then a minimum.
  return {
    hours,
    total,
    atLeast: total === AUDIT_LIMIT,
    actors: actors.size,
    endsAt: new Date(now).toISOString(),
  };
}

/** What the sidebar shows besides links: only what this account may read. */
export async function GET(request: Request) {
  if (new URL(request.url).searchParams.get("parte") === "actividad")
    return NextResponse.json(
      { activity: await lastDay() },
      { headers: { "cache-control": "no-store" } },
    );
  const { vaults, chosen } = await akpVaults<{
    id: string;
    name: string;
    space_id: string;
  }>();
  const only = chosen ? `?vaultId=${chosen}` : "";
  const [me, all, home, mine, team] = await Promise.all([
    akpOptional<OperatorMe>("/v1/operator/me"),
    // Of the base in use, as the pages they open.
    akpOptional<{ reviews: Review[] }>(`/v1/reviews${only}`),
    akpOptional<Home>(`/v1/operator/workspace-home${only}`),
    akpOptional<{ organizations: Organization[] }>("/v1/organizations"),
    // Only an administrator may read who has access.
    akpOptional<Team>("/v1/operator/team"),
  ]);
  const reviews = all?.reviews ?? [];
  const counts = { pendientes: 0, devueltas: 0, procesadas: 0 };
  for (const review of reviews) counts[reviewGroup(review.status)] += 1;
  const next = reviews
    .filter((review) => review.status === "PENDING")
    .sort((left, right) => left.updated_at.localeCompare(right.updated_at))[0];
  const about = next ? describeReview(next) : null;
  const sourceId = next?.impact_manifest?.sourceId;
  const session = home?.activeSessions[0];
  const organizationOf = new Map(
    (mine?.organizations ?? []).flatMap(({ name, spaces }) =>
      spaces.map(({ id }) => [id, name] as const),
    ),
  );
  const bases = vaults.map(({ id, name, space_id }) => ({
    id,
    name,
    organization: organizationOf.get(space_id) ?? null,
    people: [
      ...new Set(
        (team?.vaultMemberships ?? [])
          .filter((member) => member.vault_id === id && member.enabled)
          .map((member) => member.display_name),
      ),
    ],
  }));
  return NextResponse.json(
    {
      account: me?.actor
        ? { email: me.actor.email, roles: me.actor.roles }
        : null,
      permissions: [
        ...new Set(
          (me?.actor?.memberships ?? []).flatMap(
            ({ permissions }) => permissions,
          ),
        ),
      ],
      reviews: counts,
      bases,
      nextReview:
        next && about
          ? {
              id: next.id,
              title: about.subject ?? about.title,
              kind: about.kind,
              sourceId: typeof sourceId === "string" ? sourceId : null,
            }
          : null,
      sessions: (home?.activeSessions ?? [])
        .slice(0, 5)
        .map(({ id, purpose }) => ({ id, purpose })),
      session: session
        ? {
            id: session.id,
            purpose: session.purpose,
            participants: session.active_participants,
            updatedAt: session.updated_at,
            total: home!.activeSessions.length,
          }
        : null,
    },
    { headers: { "cache-control": "no-store" } },
  );
}
