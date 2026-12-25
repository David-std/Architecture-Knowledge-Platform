import { NextResponse } from "next/server";
import { akp, akpRaw } from "../../../lib/api";
import type { TestHit, TestRun } from "../../../lib/rag-settings";
import type { VaultOption } from "../../../lib/vault-scope";

interface TestBody {
  vaultId?: unknown;
  query?: unknown;
  settings?: unknown;
  evidenceReader?: unknown;
}

interface ApiHit extends Omit<TestHit, "admitted" | "path"> {
  document?: { path?: string };
}

interface SearchResponse {
  code?: string;
  hits?: ApiHit[];
  exploratoryHits?: ApiHit[];
  warnings?: string[];
  settingsTest?: TestRun["report"];
}

const SHOWN_HITS = 10;

const shown = (hits: ApiHit[] | undefined, admitted: boolean): TestHit[] =>
  (hits ?? []).map((hit) => ({
    documentId: hit.documentId,
    ...(hit.unitId ? { unitId: hit.unitId } : {}),
    title: hit.title,
    ...(hit.document?.path ? { path: hit.document.path } : {}),
    excerpt: hit.excerpt,
    trust: hit.trust,
    reasons: hit.reasons,
    admitted,
  }));

/**
 * Same-origin proxy for one settings test: POST /v1/search with the person's
 * own session and the edited settings, which the API validates and never
 * stores. Returns only what the comparison shows.
 */
export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  try {
    if (!host || new URL(origin ?? "").host !== host)
      return new Response(null, { status: 403 });
  } catch {
    return new Response(null, { status: 403 });
  }
  const body = (await request.json().catch(() => ({}))) as TestBody;
  const query = typeof body.query === "string" ? body.query.trim() : "";
  if (!query || query.length > 2000 || typeof body.vaultId !== "string")
    return NextResponse.json(
      { code: "INVALID_SEARCH_REQUEST" },
      { status: 400 },
    );
  const { vaults } = await akp<{ vaults: VaultOption[] }>("/v1/vaults");
  const vault = vaults.find((item) => item.id === body.vaultId);
  if (!vault)
    return NextResponse.json({ code: "VAULT_NOT_FOUND" }, { status: 404 });

  const upstream = await akpRaw("/v1/search", {
    method: "POST",
    body: JSON.stringify({
      spaceId: vault.space_id,
      vaultId: vault.id,
      query,
      limit: SHOWN_HITS,
      settingsTest: {
        ...(body.settings ? { settings: body.settings } : {}),
        ...(body.evidenceReader ? { evidenceReader: body.evidenceReader } : {}),
      },
    }),
  });
  const result = (await upstream.json().catch(() => ({}))) as SearchResponse;
  if (!upstream.ok || !result.settingsTest)
    return NextResponse.json(
      { code: result.code ?? "REQUEST_FAILED" },
      { status: upstream.ok ? 502 : upstream.status },
    );
  // Search's own order: admitted passages, then the exploratory ones.
  const run: TestRun = {
    hits: [
      ...shown(result.hits, true),
      ...shown(result.exploratoryHits, false),
    ].slice(0, SHOWN_HITS),
    warnings: result.warnings ?? [],
    report: result.settingsTest,
  };
  return NextResponse.json(run, { headers: { "cache-control": "no-store" } });
}
