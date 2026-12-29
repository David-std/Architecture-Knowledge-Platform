import type { SearchSuggestions } from "../../../lib/search-words";
import { NextResponse } from "next/server";
import { akp, akpRaw } from "../../../lib/api";
import { sameOrigin } from "../../../lib/sign-in";
import type { VaultOption } from "../../../lib/vault-scope";

const NONE: SearchSuggestions = { suggestions: [] };

/**
 * Same-origin proxy from a search box to POST /v1/search/suggestions with the
 * person's own session. A failure only means that nothing is offered.
 */
export async function POST(request: Request) {
  if (!sameOrigin(request)) return new Response(null, { status: 403 });
  const { vaultId, text } = (await request.json().catch(() => ({}))) as {
    vaultId?: unknown;
    text?: unknown;
  };
  if (typeof vaultId !== "string" || typeof text !== "string")
    return new Response(null, { status: 400 });
  const { vaults } = await akp<{ vaults: VaultOption[] }>("/v1/vaults");
  const vault = vaults.find((item) => item.id === vaultId);
  if (!vault || text.trim().length < 2 || text.length > 200)
    return NextResponse.json(NONE);
  const answer = await akpRaw("/v1/search/suggestions", {
    method: "POST",
    body: JSON.stringify({ spaceId: vault.space_id, vaultId, text }),
  });
  return NextResponse.json(
    answer.ok ? ((await answer.json()) as SearchSuggestions) : NONE,
    { headers: { "cache-control": "no-store" } },
  );
}
