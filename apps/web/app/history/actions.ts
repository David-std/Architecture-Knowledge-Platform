"use server";
import { redirect } from "next/navigation";
import { akp, akpRaw } from "../../lib/api";
import { t } from "../../lib/i18n";
import { VERDICTS, type Verdict } from "../../lib/history";

const text = (form: FormData, name: string) =>
  String(form.get(name) ?? "").trim();
const back = (
  id: string,
  said: { notice?: string; error?: string; propose?: Record<string, string> },
) =>
  `/history?${new URLSearchParams({
    ...(id ? { ver: id } : {}),
    ...(said.propose ?? {}),
    ...(said.notice ? { notice: said.notice } : {}),
    ...(said.error ? { error: said.error } : {}),
  })}`;

/** Who reads an entry: whoever reads the base, or only its writer. */
export async function shareEntry(form: FormData): Promise<void> {
  const id = text(form, "id");
  const team = text(form, "visibility") === "TEAM";
  await akp(`/v1/history/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ visibility: team ? "TEAM" : "ME" }),
  });
  redirect(
    back(id, {
      notice: team ? t("Ahora la ve tu equipo") : t("Ahora solo la ves tú"),
    }),
  );
}

export async function deleteEntry(form: FormData): Promise<void> {
  await akp(`/v1/history/${encodeURIComponent(text(form, "id"))}`, {
    method: "DELETE",
  });
  redirect(back("", { notice: t("Entrada eliminada") }));
}

export async function shareConversation(form: FormData): Promise<void> {
  const id = text(form, "id");
  const team = text(form, "visibility") === "TEAM";
  await akp(`/v1/history-conversations/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ visibility: team ? "TEAM" : "ME" }),
  });
  redirect(`/history?vista=conversaciones&ver=${encodeURIComponent(id)}`);
}

export async function deleteConversation(form: FormData): Promise<void> {
  await akp(
    `/v1/history-conversations/${encodeURIComponent(text(form, "id"))}`,
    { method: "DELETE" },
  );
  redirect("/history?vista=conversaciones");
}

/** Takes a decision to review, with what was said of each approved document. */
export async function proposeDecision(form: FormData): Promise<void> {
  const id = text(form, "id");
  const decisions = form.getAll("decision").map(Number);
  const policy = text(form, "kind") === "policy";
  const evaluation = form.getAll("documentId").map((value) => {
    const documentId = String(value);
    const verdict = text(form, `verdict-${documentId}`) as Verdict;
    return {
      documentId,
      verdict,
      why: text(form, `why-${documentId}`) || VERDICTS()[verdict],
      ...(verdict === "AMENDS"
        ? { newText: text(form, `text-${documentId}`) }
        : {}),
    };
  });
  const response = await akpRaw(
    `/v1/history/${encodeURIComponent(id)}/proposals`,
    {
      method: "POST",
      body: JSON.stringify({
        decisions,
        kind: policy ? "policy" : "decision",
        evaluation,
      }),
    },
  );
  const body = (await response.json().catch(() => ({}))) as {
    reviewId?: string;
    code?: string;
  };
  redirect(
    body.reviewId && response.ok
      ? `/reviews/${body.reviewId}`
      : back(id, {
          propose: policy
            ? { politica: String(decisions[0]) }
            : { proponer: "1" },
          error: body.code ?? String(response.status),
        }),
  );
}
