"use server";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { akpRaw } from "../../lib/api";
import { formText, formTexts } from "../../lib/form-text";
import { fileParts, restored, retired, withBody } from "./file-text";

export interface CorrectState {
  code?: string;
  /** What the check of the text says is wrong, in its words. */
  issues?: string[];
}

interface Refusal {
  code?: string;
  reviewId?: string;
  issues?: Array<{ severity?: string; message?: string }>;
}

async function post(
  route: string,
  body: unknown,
): Promise<{ body: Refusal; refused?: CorrectState }> {
  const response = await akpRaw(route, {
    method: "POST",
    headers: { "idempotency-key": `web-correct-${randomUUID()}` },
    body: JSON.stringify(body),
  });
  const said = (await response.json().catch(() => ({}))) as Refusal;
  return response.ok
    ? { body: said }
    : {
        body: said,
        refused: {
          code: said.code ?? String(response.status),
          issues: (said.issues ?? []).flatMap(({ severity, message }) =>
            severity === "ERROR" && message ? [message] : [],
          ),
        },
      };
}

/**
 * Takes to review what was corrected: the proposal that came back, once more,
 * or an approved document with another text.
 */
export async function sendCorrection(
  _before: CorrectState,
  form: FormData,
): Promise<CorrectState> {
  const text = (name: string) => formText(form, name);
  const reason = text("reason").trim();
  const what = text("what");
  const originals = formTexts(form, "original");
  const bodies = formTexts(form, "body");
  const changes = form.getAll("path").map((path, index) => {
    const original = originals[index]!;
    return {
      path: String(path),
      reason,
      content:
        what === "RETIRE"
          ? retired(original)
          : what === "RESTORE"
            ? restored(original)
            : withBody(fileParts(original), bodies[index]!),
    };
  });
  const returned = text("reviewId");
  let reviewId = returned;
  if (returned) {
    const url = `/v1/reviews/${encodeURIComponent(returned)}`;
    const revised = await post(`${url}/revise`, { changes });
    if (revised.refused) return revised.refused;
    const sent = await post(`${url}/submit`, {});
    if (sent.refused) return sent.refused;
  } else {
    if (
      changes.every(
        ({ content }, index) =>
          // What Git gives back has no last line end.
          content.trimEnd() === originals[index]!.trimEnd(),
      )
    )
      return { code: "NOTHING_CHANGED" };
    const made = await post("/v1/proposals", {
      spaceId: text("spaceId"),
      vaultId: text("vaultId"),
      summary: text(
        what === "RETIRE"
          ? "retireSummary"
          : what === "RESTORE"
            ? "restoreSummary"
            : "correctSummary",
      ),
      changes,
    });
    if (made.refused) return made.refused;
    reviewId = made.body.reviewId ?? "";
  }
  revalidatePath("/reviews");
  redirect(`/reviews/${reviewId}`);
}
