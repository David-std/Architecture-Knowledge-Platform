import { NextResponse } from "next/server";
import { akpOptional } from "../../../lib/api";
import { reviewGroup } from "../../../lib/review-groups";
import { describeReview } from "../../../lib/review-title";

type OperatorMe = { actor: { email: string; roles: string[] } | null };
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

/** What the sidebar shows besides links: only what this account may read. */
export async function GET() {
  const [me, all, home, registry] = await Promise.all([
    akpOptional<OperatorMe>("/v1/operator/me"),
    akpOptional<{ reviews: Review[] }>("/v1/reviews"),
    akpOptional<Home>("/v1/operator/workspace-home"),
    akpOptional<{ vaults: Array<{ id: string; name: string }> }>("/v1/vaults"),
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
  const bases = await Promise.all(
    (registry?.vaults ?? []).slice(0, 5).map(async ({ id, name }) => ({
      id,
      name,
      documents:
        (
          await akpOptional<{ total?: number }>(
            `/v1/vaults/${encodeURIComponent(id)}/documents?limit=1`,
          )
        )?.total ?? null,
    })),
  );
  return NextResponse.json(
    {
      account: me?.actor
        ? { email: me.actor.email, roles: me.actor.roles }
        : null,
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
