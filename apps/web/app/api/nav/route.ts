import { NextResponse } from "next/server";
import { akpOptional } from "../../../lib/api";
import { describeReview } from "../../../lib/review-title";

type OperatorMe = { actor: { email: string; roles: string[] } | null };
type Reviews = {
  reviews: Array<{ id: string; impact_manifest?: unknown; created_at: string }>;
};
type Home = {
  activeSessions: Array<{ id: string; purpose: string; updated_at: string }>;
};

/** What the sidebar shows besides links: only what this account may read. */
export async function GET() {
  const [me, pending, home] = await Promise.all([
    akpOptional<OperatorMe>("/v1/operator/me"),
    akpOptional<Reviews>("/v1/reviews?status=PENDING"),
    akpOptional<Home>("/v1/operator/workspace-home"),
  ]);
  const oldest = [...(pending?.reviews ?? [])].sort((left, right) =>
    left.created_at.localeCompare(right.created_at),
  )[0];
  return NextResponse.json(
    {
      account: me?.actor
        ? { email: me.actor.email, roles: me.actor.roles }
        : null,
      pendingReviews: pending?.reviews.length ?? 0,
      nextReview: oldest
        ? { id: oldest.id, title: describeReview(oldest).title }
        : null,
      sessions: (home?.activeSessions ?? [])
        .slice(0, 3)
        .map(({ id, purpose, updated_at }) => ({ id, purpose, updated_at })),
    },
    { headers: { "cache-control": "no-store" } },
  );
}
