import { createHash } from "node:crypto";
import { akpOptional } from "./api";
import type { AnswerCitation, AnswerResult } from "./answer";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const nothing = (status: AnswerResult["status"], warnings?: string[]) =>
  ({
    status,
    answer: null,
    claims: [],
    evidence: [],
    ...(warnings ? { warnings } : {}),
  }) satisfies AnswerResult;

/**
 * What the API answered, for the screen. It attaches the exact cited text to
 * each citation, but only when the document is still at the cited revision
 * and the text hashes to the citation's passageSha256.
 */
export async function presentAnswer(
  httpStatus: number,
  body: Partial<AnswerResult> & { code?: string },
): Promise<AnswerResult> {
  if (httpStatus === 403 || httpStatus === 404) return nothing("ACCESS_DENIED");
  if (body.code === "ANSWERS_TURNED_OFF") return nothing("TURNED_OFF");
  if (body.code === "MODEL_LIMIT_REACHED") return nothing("LIMIT_REACHED");
  if (httpStatus === 503) return nothing("WRITER_UNAVAILABLE");
  if (body.code?.includes("AS_OF_BEFORE_FIRST_REVISION"))
    return nothing("NO_CANDIDATES", ["AS_OF_BEFORE_FIRST_REVISION"]);
  if (httpStatus >= 400 || !body.status) return nothing("FAILED");
  const result: AnswerResult = {
    ...nothing(body.status),
    ...body,
    status: body.status,
  };
  const documents = new Map(
    await Promise.all(
      [...new Set(result.claims.map((one) => one.citation.documentId))].map(
        async (id) => {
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
          return [id, document] as const;
        },
      ),
    ),
  );
  const withText = (citation: AnswerCitation): AnswerCitation => {
    const document = documents.get(citation.documentId);
    if (!document) return citation;
    const titled = { ...citation, title: document.title };
    if ((document.revision ?? document.current_revision) !== citation.revision)
      return titled;
    const text = document.body.slice(citation.startUtf16, citation.endUtf16);
    return sha(text) === citation.passageSha256 ? { ...titled, text } : titled;
  };
  return {
    ...result,
    claims: result.claims.map((claim) => ({
      ...claim,
      citation: withText(claim.citation),
    })),
  };
}

interface QuestionRecord {
  id: string;
  vaultId: string | null;
  question: string;
  state: "RUNNING" | "WAITING" | "DONE" | "FAILED" | "INTERRUPTED";
  startedAt: string;
  request: {
    language?: "es" | "en";
    minimumTrust?: string;
    mode?: "STANDARD" | "OVERVIEW";
    asOf?: string;
  };
  httpStatus: number | null;
  response: Record<string, unknown> | null;
}

/** A question that was asked before, as the screen left it. */
export interface KeptQuestion {
  id: string;
  vaultId: string;
  question: string;
  startedAt: string;
  language: "es" | "en";
  reviewedOnly: boolean;
  mode: "STANDARD" | "OVERVIEW";
  asOfDate: string;
  /** Null while it is being answered. */
  result: AnswerResult | null;
}

export async function keptQuestion(id: string): Promise<KeptQuestion | null> {
  const found = await akpOptional<{ question: QuestionRecord }>(
    `/v1/questions/${encodeURIComponent(id)}`,
  );
  if (!found) return null;
  const { question: one } = found;
  return {
    id: one.id,
    vaultId: one.vaultId ?? "",
    question: one.question,
    startedAt: one.startedAt,
    language: one.request.language ?? "es",
    reviewedOnly: one.request.minimumTrust !== "MACHINE_SUPPORTED",
    mode: one.request.mode ?? "STANDARD",
    asOfDate: one.request.asOf?.slice(0, 10) ?? "",
    result:
      one.state === "RUNNING"
        ? null
        : one.state === "INTERRUPTED"
          ? await presentAnswer(500, {})
          : await presentAnswer(one.httpStatus ?? 500, one.response ?? {}),
  };
}
