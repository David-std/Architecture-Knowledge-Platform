"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { akp } from "../../lib/api";
import { errorCode } from "../../lib/settings";

const CODE = /^[A-Z]{4}-[A-Z]{4}$/u;

export async function decideConnection(form: FormData): Promise<void> {
  const code = String(form.get("code") ?? "");
  if (!CODE.test(code)) redirect("/conectar?resultado=error");
  const approve = form.get("decision") === "approve";
  const bases = form.getAll("vaultId").map(String);
  let returnTo: string | null = null;
  let result = approve ? "conectada" : "rechazada";
  try {
    const decided = await akp<{ returnTo: string | null }>(
      `/v1/connections/device/${code}/decision`,
      {
        method: "POST",
        body: JSON.stringify({
          approve,
          ...(approve
            ? {
                ...(form.has("actions")
                  ? { actions: form.getAll("actions").map(String) }
                  : {}),
                vaultIds: form.get("reach") === "some" ? bases : null,
                lifetimeDays: Number(form.get("lifetimeDays") ?? 30),
              }
            : {}),
        }),
      },
    );
    returnTo = decided.returnTo;
  } catch (error) {
    result =
      errorCode(error) === "DEVICE_SIGN_IN_NOT_FOUND" ? "caducada" : "error";
  }
  revalidatePath("/agents");
  // The application that brought the person here waits for its answer.
  redirect(returnTo ?? `/conectar?resultado=${result}`);
}
