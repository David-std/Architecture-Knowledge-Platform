"use server";

import { unstable_rethrow } from "next/navigation";
import { revalidatePath } from "next/cache";
import { akp } from "../../../lib/api";
import { errorCode } from "../../../lib/settings";
import { refusal, toolOf } from "../../../lib/tools";

export interface ToolFormState {
  error?: string;
  /** Whose the token is, once its tool has said so. */
  found?: { account: string; places: Array<{ id: string; name: string }> };
  done?: true;
  /** Connected, although it could not be allowed to write. */
  id?: string;
}

const said = (form: FormData, name: string) =>
  String(form.get(name) ?? "").trim();

const access = (form: FormData) => ({
  token: said(form, "token"),
  ...(said(form, "email") ? { email: said(form, "email") } : {}),
  ...(said(form, "site") ? { site: said(form, "site") } : {}),
});

async function send(
  route: string,
  method: "POST" | "PUT" | "DELETE",
  body?: object,
): Promise<ToolFormState & { answer?: unknown }> {
  try {
    const answer = await akp<unknown>(route, {
      method,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { answer };
  } catch (error) {
    unstable_rethrow(error);
    return { error: refusal(errorCode(error)) };
  }
}

/**
 * The first press asks the tool whose the token is; the second, with what to
 * read already chosen, keeps it. The token never comes back in the answer.
 */
export async function connectTool(
  _state: ToolFormState,
  form: FormData,
): Promise<ToolFormState> {
  const provider = toolOf(said(form, "provider"))?.id;
  if (!provider) return { error: refusal("INVALID_REQUEST") };
  const scope = {
    spaceId: said(form, "spaceId"),
    vaultId: said(form, "vaultId"),
  };
  const id = said(form, "id");
  if (said(form, "step") !== "keep") {
    const { error, answer } = await send("/v1/tool-connections/check", "POST", {
      ...scope,
      provider,
      ...access(form),
    });
    return error
      ? { error }
      : { found: answer as NonNullable<ToolFormState["found"]> };
  }
  const places = form.getAll("place").map(String);
  const { error, answer } = id
    ? await send(`/v1/tool-connections/${encodeURIComponent(id)}`, "PUT", {
        ...access(form),
        places,
      })
    : await send("/v1/tool-connections", "POST", {
        ...scope,
        provider,
        ...access(form),
        places,
      });
  if (error) return { error, ...(id ? { id } : {}) };
  const connected = id || String((answer as { id?: unknown })?.id ?? "");
  const writing = `/v1/tool-connections/${encodeURIComponent(connected)}/writing`;
  const { email, token } = access(form);
  const refused =
    said(form, "writes") === "yes"
      ? await send(writing, "PUT", {
          enabled: true,
          token,
          ...(email ? { email } : {}),
        })
      : said(form, "wrote") === "yes"
        ? await send(writing, "PUT", { enabled: false })
        : {};
  revalidatePath("/admin/connectors");
  return refused.error
    ? { error: refused.error, id: connected }
    : { done: true };
}

/** Lets AKP write in the tool; the token that reads will do if it may. */
export async function allowWriting(
  _state: ToolFormState,
  form: FormData,
): Promise<ToolFormState> {
  const { error } = await send(
    `/v1/tool-connections/${encodeURIComponent(said(form, "id"))}/writing`,
    "PUT",
    { enabled: true, ...access(form) },
  );
  if (error) return { error };
  revalidatePath("/admin/connectors");
  return { done: true };
}

/** What needs no token: pause, resume, stop writing and disconnect. */
export async function changeTool(
  _state: ToolFormState,
  form: FormData,
): Promise<ToolFormState> {
  const route = `/v1/tool-connections/${encodeURIComponent(said(form, "id"))}`;
  const change = said(form, "change");
  const { error } =
    change === "disconnect"
      ? await send(route, "DELETE")
      : change === "write" || change === "stop-writing"
        ? await send(`${route}/writing`, "PUT", { enabled: change === "write" })
        : await send(route, "PUT", { active: change === "resume" });
  if (error) return { error };
  revalidatePath("/admin/connectors");
  return { done: true };
}
