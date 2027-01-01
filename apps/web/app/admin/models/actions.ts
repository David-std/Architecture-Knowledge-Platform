"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { akp } from "../../../lib/api";
import {
  ASSISTANT_ROLES,
  errorCode,
  modelRoleFromForm,
  type ModelRolesResponse,
} from "../../../lib/settings";

const UUID = /^[0-9a-f-]{36}$/iu;
const ROLE = /^[A-Z_]{1,40}$/u;

/** A knowledge base's settings page; anything else returns to Models. */
const SETTINGS_PAGE = /^\/knowledge-bases\/[0-9a-f-]{36}$/iu;

function target(form: FormData) {
  const spaceId = String(form.get("spaceId") ?? "");
  const role = String(form.get("role") ?? "");
  if (!UUID.test(spaceId) || !ROLE.test(role))
    throw new Error("MODEL_ROLE_TARGET_INVALID");
  const returnTo = String(form.get("returnTo") ?? "");
  const done = (code: string): never => {
    const result = `role=${encodeURIComponent(role)}&result=${encodeURIComponent(code)}`;
    revalidatePath("/admin/models");
    if (SETTINGS_PAGE.test(returnTo)) {
      revalidatePath(returnTo);
      redirect(`${returnTo}?tab=settings&${result}`);
    }
    redirect(`/admin/models?space=${encodeURIComponent(spaceId)}&${result}`);
  };
  return { spaceId, role, done };
}

const roleUrl = (spaceId: string, role: string) =>
  `/v1/spaces/${encodeURIComponent(spaceId)}/model-roles/${encodeURIComponent(role)}`;

export async function saveModelRole(form: FormData): Promise<void> {
  const { spaceId, role, done } = target(form);
  let code = "SAVED";
  try {
    await akp(roleUrl(spaceId, role), {
      method: "PUT",
      body: JSON.stringify(modelRoleFromForm(form)),
    });
  } catch (error) {
    code = errorCode(error);
  }
  return done(code);
}

/**
 * One choice for every task that can take it. The assistant does not need a
 * translator: whoever asks through it already asks in both languages.
 */
export async function saveEveryRole(form: FormData): Promise<void> {
  const spaceId = String(form.get("spaceId") ?? "");
  if (!UUID.test(spaceId)) throw new Error("MODEL_ROLE_TARGET_INVALID");
  const back = (code: string): never => {
    revalidatePath("/admin/models");
    redirect(
      `/admin/models?space=${encodeURIComponent(spaceId)}&result=${encodeURIComponent(code)}`,
    );
  };
  let asked: ReturnType<typeof modelRoleFromForm>;
  try {
    asked = modelRoleFromForm(form);
  } catch (error) {
    return back(errorCode(error));
  }
  let { apiKey, ...setting } = asked;
  let code = "SAVED";
  for (const role of form.getAll("role").map(String)) {
    if (!ROLE.test(role)) continue;
    // The Evidence Reader does not speak the protocol of Anthropic.
    if (role === "EVIDENCE_READER" && setting.providerKind === "ANTHROPIC")
      continue;
    const without =
      setting.providerKind === "ASSISTANT" && !ASSISTANT_ROLES.has(role);
    try {
      const { roles } = await akp<ModelRolesResponse>(roleUrl(spaceId, role), {
        method: without ? "DELETE" : "PUT",
        ...(without
          ? {}
          : {
              body: JSON.stringify({
                ...setting,
                ...(apiKey ? { apiKey } : {}),
              }),
            }),
      });
      // The key is kept once: the other tasks name the one just saved.
      const saved = roles.find((each) => each.role === role)?.setting;
      if (apiKey && saved && "credentialEnv" in saved && saved.credentialEnv) {
        setting = {
          ...setting,
          credentialEnv: saved.credentialEnv,
        } as typeof setting;
        apiKey = undefined;
      }
    } catch (error) {
      const failed = errorCode(error);
      // A model that cannot see still does everything else.
      if (failed === "MODEL_CANNOT_SEE_PICTURES") {
        code = "SAVED_WITHOUT_PICTURES";
        continue;
      }
      code = failed;
      break;
    }
  }
  return back(code);
}

export async function verifyModelRole(form: FormData): Promise<void> {
  const { spaceId, role, done } = target(form);
  let code: string;
  try {
    code = (
      await akp<{ code: string }>(`${roleUrl(spaceId, role)}/verify`, {
        method: "POST",
        body: JSON.stringify(modelRoleFromForm(form)),
      })
    ).code;
  } catch (error) {
    code = errorCode(error);
  }
  return done(code);
}

/** Gives the model of a task the approved documents that went without it. */
export async function readAgainForRole(form: FormData): Promise<void> {
  const { spaceId, role, done } = target(form);
  let code: string;
  try {
    const { asked } = await akp<{ asked: number }>(
      `${roleUrl(spaceId, role)}/read-again`,
      { method: "POST" },
    );
    code = asked ? "READ_AGAIN" : "NOTHING_TO_READ_AGAIN";
  } catch (error) {
    code = errorCode(error);
  }
  return done(code);
}

export async function resetModelRole(form: FormData): Promise<void> {
  const { spaceId, role, done } = target(form);
  let code = "RESET";
  try {
    await akp(roleUrl(spaceId, role), { method: "DELETE" });
  } catch (error) {
    code = errorCode(error);
  }
  return done(code);
}

/** How many calls to paid models the space makes in a month; empty, any. */
export async function savePaidLimit(form: FormData): Promise<void> {
  const spaceId = String(form.get("spaceId") ?? "");
  const typed = String(form.get("limit") ?? "").trim();
  let code = "LIMIT_SAVED";
  try {
    await akp(`/v1/spaces/${encodeURIComponent(spaceId)}/paid-model-limit`, {
      method: "PUT",
      body: JSON.stringify({ limit: typed ? Number(typed) : null }),
    });
  } catch (error) {
    code = errorCode(error);
  }
  redirect(
    `/admin/models?${new URLSearchParams({ space: spaceId, result: code })}`,
  );
}
