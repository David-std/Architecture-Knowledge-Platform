"use server";
import { redirect } from "next/navigation";
import { akp, akpRaw } from "../../lib/api";
import { formText, formTexts } from "../../lib/form-text";
import { t } from "../../lib/i18n";
import { VERDICTS, type HistoryEntry, type Verdict } from "../../lib/history";

const text = (form: FormData, name: string) => formText(form, name).trim();
const back = (id: string, said: { notice?: string }) =>
  `/history?${new URLSearchParams({
    ...(id ? { ver: id } : {}),
    ...(said.notice ? { notice: said.notice } : {}),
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
export async function proposeDecision(
  _before: { code?: string },
  form: FormData,
): Promise<{ code?: string }> {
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
  if (!body.reviewId || !response.ok)
    return { code: body.code ?? String(response.status) };
  redirect(`/reviews/${body.reviewId}`);
}

/** Writes in the history, or corrects what is there. */
export async function writeEntry(
  _before: { code?: string },
  form: FormData,
): Promise<{ code?: string }> {
  const id = text(form, "id");
  const { decisions: before = [], ...rest } = JSON.parse(
    text(form, "content") || "{}",
  ) as Partial<HistoryEntry["content"]>;
  const said = formTexts(form, "decision");
  const whys = formTexts(form, "why");
  const kept = form.getAll("kept").map(String);
  const words = (name: string) => {
    const value = text(form, name);
    return value ? { [name]: value } : {};
  };
  const content = {
    references: rest.references ?? [],
    ...words("asked"),
    ...words("done"),
    ...words("results"),
    ...words("pending"),
    decisions: said.flatMap((decision, index) =>
      decision.trim()
        ? [
            {
              // What it had that is not changed here, as what was left aside.
              decidedBy: "PERSON" as const,
              leftAside: [],
              ...(kept[index] ? before[Number(kept[index])] : {}),
              decision: decision.trim(),
              why: whys[index]?.trim() ?? "",
            },
          ]
        : [],
    ),
  };
  const response = await akpRaw(
    id ? `/v1/history/${encodeURIComponent(id)}` : "/v1/history",
    {
      method: id ? "PATCH" : "POST",
      body: JSON.stringify({
        title: text(form, "title"),
        content,
        ...(id
          ? {}
          : {
              vaultId: text(form, "vaultId"),
              visibility: text(form, "visibility") === "ME" ? "ME" : "TEAM",
            }),
      }),
    },
  );
  const body = (await response.json().catch(() => ({}))) as {
    id?: string;
    code?: string;
  };
  if (!response.ok) return { code: body.code ?? String(response.status) };
  redirect(back(id || body.id || "", { notice: t("Guardado") }));
}
