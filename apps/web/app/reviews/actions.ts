"use server";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect, unstable_rethrow } from "next/navigation";
import { akp } from "../../lib/api";
import { errorCode } from "../../lib/settings";

/**
 * Approves the chosen ones, one after another as they are published. Each has
 * its own decision, under the same rules as from its page: one that is refused
 * does not stop the rest.
 */
export async function approveSeveral(form: FormData): Promise<void> {
  const reason = String(form.get("reason") ?? "").trim();
  const chosen = [...new Set(form.getAll("review").map(String))].slice(0, 50);
  let approved = 0;
  const refused: string[] = [];
  for (const id of reason ? chosen : []) {
    try {
      await akp(`/v1/reviews/${encodeURIComponent(id)}/decision`, {
        method: "POST",
        headers: { "idempotency-key": `web-review-${id}-${randomUUID()}` },
        body: JSON.stringify({ decision: "APPROVE", reason }),
      });
      approved += 1;
    } catch (error) {
      unstable_rethrow(error);
      refused.push(`${id}.${errorCode(error)}`);
    }
  }
  revalidatePath("/reviews");
  redirect(
    `/reviews?${new URLSearchParams({
      grupo: "pendientes",
      aprobadas: String(approved),
      ...(refused.length ? { rechazos: refused.join(",") } : {}),
    })}`,
  );
}
