import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { akp, akpOptional } from "../../../lib/api";
import {
  asOfFromDate,
  type AnswerCitation,
  type AnswerResult,
} from "../../../lib/answer";
import type { VaultOption } from "../../../lib/vault-scope";

interface AskBody {
  vaultId?: unknown;
  query?: unknown;
  language?: unknown;
  reviewedOnly?: unknown;
  asOfDate?: unknown;
  mode?: unknown;
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/**
 * Same-origin proxy from the browser to POST /v1/answer with the person's own
 * session. It attaches the exact cited text to each citation, but only when
 * the document is still at the cited revision and the text hashes to the
 * citation's passageSha256; otherwise the citation is shown without text.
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

  const body = (await request.json().catch(() => ({}))) as AskBody;
  const query = typeof body.query === "string" ? body.query.trim() : "";
  const language = body.language === "en" ? "en" : "es";
  if (!query || query.length > 2000 || typeof body.vaultId !== "string")
    return NextResponse.json({ status: "FAILED" }, { status: 400 });

  const asOf = asOfFromDate(body.asOfDate);
  const { vaults } = await akp<{ vaults: VaultOption[] }>("/v1/vaults");
  const vault = vaults.find((item) => item.id === body.vaultId);
  if (!vault) return NextResponse.json({ status: "ACCESS_DENIED" });

  let result: AnswerResult | null;
  try {
    result = await akpOptional<AnswerResult>("/v1/answer", {
      method: "POST",
      body: JSON.stringify({
        spaceId: vault.space_id,
        vaultId: vault.id,
        query,
        language,
        minimumTrust:
          body.reviewedOnly === false ? "MACHINE_SUPPORTED" : "HUMAN_REVIEWED",
        ...(asOf ? { asOf } : {}),
        // Chosen by the person; never switched here.
        mode: body.mode === "OVERVIEW" ? "OVERVIEW" : "STANDARD",
      }),
    });
  } catch (error) {
    if (
      asOf &&
      error instanceof Error &&
      error.message.includes("AS_OF_BEFORE_FIRST_REVISION")
    )
      return NextResponse.json({
        status: "NO_CANDIDATES",
        answer: null,
        claims: [],
        evidence: [],
        warnings: ["AS_OF_BEFORE_FIRST_REVISION"],
      });
    const unavailable =
      error instanceof Error && /^AKP 503/u.test(error.message);
    return NextResponse.json({
      status: unavailable ? "WRITER_UNAVAILABLE" : "FAILED",
    });
  }
  if (!result) return NextResponse.json({ status: "ACCESS_DENIED" });

  const documents = new Map<
    string,
    { body: string; title: string; revision: string } | null
  >();
  for (const id of new Set(result.claims.map((c) => c.citation.documentId))) {
    // An as-of answer cites an earlier revision: fetch the text at it.
    const revision = result.asOf?.revision;
    const document = await akpOptional<{
      body: string;
      title: string;
      current_revision: string;
      revision?: string;
    }>(
      `/v1/documents/${encodeURIComponent(id)}` +
        (revision ? `?revision=${encodeURIComponent(revision)}` : ""),
    );
    documents.set(
      id,
      document
        ? {
            body: document.body,
            title: document.title,
            revision: document.revision ?? document.current_revision,
          }
        : null,
    );
  }
  const withText = (citation: AnswerCitation): AnswerCitation => {
    const document = documents.get(citation.documentId);
    if (!document) return citation;
    const titled = { ...citation, title: document.title };
    if (document.revision !== citation.revision) return titled;
    const text = document.body.slice(citation.startUtf16, citation.endUtf16);
    return sha(text) === citation.passageSha256 ? { ...titled, text } : titled;
  };
  return NextResponse.json({
    ...result,
    claims: result.claims.map((claim) => ({
      ...claim,
      citation: withText(claim.citation),
    })),
  });
}
