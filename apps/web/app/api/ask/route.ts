import { NextResponse } from "next/server";
import { akp, akpRaw } from "../../../lib/api";
import { asOfFromDate } from "../../../lib/answer";
import { keptQuestion, presentAnswer } from "../../../lib/ask-server";
import { sameOrigin } from "../../../lib/sign-in";
import type { VaultOption } from "../../../lib/vault-scope";

interface AskBody {
  questionId?: unknown;
  vaultId?: unknown;
  query?: unknown;
  language?: unknown;
  reviewedOnly?: unknown;
  asOfDate?: unknown;
  mode?: unknown;
  exactWords?: unknown;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** How a question asked before stands, for whoever comes back to it. */
export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get("id") ?? "";
  const kept = UUID.test(id) ? await keptQuestion(id) : null;
  return kept
    ? NextResponse.json(kept, { headers: { "cache-control": "no-store" } })
    : new Response(null, { status: 404 });
}

/**
 * Same-origin proxy from the browser to POST /v1/answer with the person's own
 * session. The API finishes and keeps the answer although nobody waits.
 */
export async function POST(request: Request) {
  if (!sameOrigin(request)) return new Response(null, { status: 403 });
  const body = (await request.json().catch(() => ({}))) as AskBody;
  const query = typeof body.query === "string" ? body.query.trim() : "";
  if (!query || query.length > 2000 || typeof body.vaultId !== "string")
    return NextResponse.json({ status: "FAILED" }, { status: 400 });

  const asOf = asOfFromDate(body.asOfDate);
  const { vaults } = await akp<{ vaults: VaultOption[] }>("/v1/vaults");
  const vault = vaults.find((item) => item.id === body.vaultId);
  if (!vault) return NextResponse.json(await presentAnswer(403, {}));
  const answer = await akpRaw("/v1/answer", {
    method: "POST",
    body: JSON.stringify({
      ...(typeof body.questionId === "string" && UUID.test(body.questionId)
        ? { questionId: body.questionId }
        : {}),
      spaceId: vault.space_id,
      vaultId: vault.id,
      query,
      language: body.language === "en" ? "en" : "es",
      minimumTrust:
        body.reviewedOnly === false ? "MACHINE_SUPPORTED" : "HUMAN_REVIEWED",
      ...(asOf ? { asOf } : {}),
      ...(body.exactWords === true ? { exactWords: true } : {}),
      // Chosen by the person; never switched here.
      mode: body.mode === "OVERVIEW" ? "OVERVIEW" : "STANDARD",
    }),
  });
  return NextResponse.json(
    await presentAnswer(
      answer.status,
      (await answer.json().catch(() => ({}))) as Record<string, unknown>,
    ),
  );
}
