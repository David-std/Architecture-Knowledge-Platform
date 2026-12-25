"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { akp } from "../../lib/api";
import { errorCode } from "../../lib/settings";

async function change(
  route: string,
  method: "POST" | "PATCH",
  done: string,
  body: object = {},
): Promise<never> {
  let code = done;
  try {
    await akp(route, { method, body: JSON.stringify(body) });
  } catch (error) {
    code = errorCode(error);
  }
  revalidatePath("/", "layout");
  redirect(`/account?result=${encodeURIComponent(code)}`);
}

export async function changeName(form: FormData): Promise<void> {
  await change("/v1/account", "PATCH", "ACCOUNT_RENAMED", {
    displayName: String(form.get("displayName") ?? "").trim(),
  });
}

export async function changePassword(form: FormData): Promise<void> {
  const newPassword = String(form.get("newPassword") ?? "");
  if (newPassword !== String(form.get("again") ?? ""))
    redirect("/account?result=PASSWORDS_DIFFER");
  await change("/v1/account/password", "POST", "PASSWORD_CHANGED", {
    currentPassword: String(form.get("currentPassword") ?? ""),
    newPassword,
  });
}

export async function closeOthers(): Promise<void> {
  await change(
    "/v1/account/sessions/close-others",
    "POST",
    "OTHER_SESSIONS_CLOSED",
  );
}
