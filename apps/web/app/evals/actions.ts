"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { akp } from "../../lib/api";
import { errorCode } from "../../lib/settings";

const said = (form: FormData, name: string) =>
  String(form.get(name) ?? "").trim();

const baseOf = (form: FormData) => ({
  spaceId: said(form, "spaceId"),
  vaultId: said(form, "vaultId"),
});

/** Does one thing about the evaluation of a base and goes back to it. */
async function change(
  form: FormData,
  done: string,
  route: string,
  method: "POST" | "DELETE",
  body?: object,
): Promise<never> {
  let code = done;
  try {
    await akp(route, {
      method,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch (error) {
    code = errorCode(error);
  }
  revalidatePath("/evals");
  redirect(
    `/evals?${new URLSearchParams({ vaultId: said(form, "vaultId"), resultado: code }).toString()}`,
  );
}

/** Asks every question of the base now; it takes a second for each. */
export async function evaluateNow(form: FormData): Promise<void> {
  await change(form, "DONE", "/v1/evals/run", "POST", baseOf(form));
}

export async function addQuestion(form: FormData): Promise<void> {
  await change(form, "ADDED", "/v1/evals/questions", "POST", {
    ...baseOf(form),
    query: said(form, "query"),
    documentId: said(form, "documentId"),
  });
}

export async function removeQuestion(form: FormData): Promise<void> {
  await change(
    form,
    "REMOVED",
    `/v1/evals/questions/${encodeURIComponent(said(form, "questionId"))}?${new URLSearchParams(baseOf(form)).toString()}`,
    "DELETE",
  );
}
