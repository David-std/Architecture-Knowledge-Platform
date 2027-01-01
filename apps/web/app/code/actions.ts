"use server";

import { unstable_rethrow } from "next/navigation";
import { revalidatePath } from "next/cache";
import { akp } from "../../lib/api";
import { errorCode } from "../../lib/settings";

async function change(
  route: string,
  method: "POST" | "PATCH" | "DELETE",
  body?: object,
): Promise<string | null> {
  try {
    await akp(route, {
      method,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch (error) {
    unstable_rethrow(error);
    return errorCode(error);
  }
  revalidatePath("/code");
  return null;
}

/** "team/api", an address or what `git remote` says, as a web address. */
function address(written: string): string {
  const text = written.trim().replace(/(?:\.git)?\/*$/u, "");
  if (/^[\w.-]+\/[\w.-]+$/u.test(text)) return `https://github.com/${text}`;
  const remote =
    /^(?:\w+:\/\/)?(?:[^@/]*@)?([a-z0-9.-]+\.[a-z]{2,})[:/](.+)$/iu.exec(text);
  return remote ? `https://${remote[1]!.toLowerCase()}/${remote[2]}` : text;
}

/** Each returns why not, or nothing when it is done. */
export async function addRepository(
  _before: string | null,
  form: FormData,
): Promise<string | null> {
  return change("/v1/projects", "POST", {
    vaultId: String(form.get("vaultId") ?? ""),
    repositoryUrl: address(String(form.get("repository") ?? "")),
  });
}

export async function removeRepository(form: FormData): Promise<void> {
  await change(
    `/v1/projects/${encodeURIComponent(String(form.get("project") ?? ""))}`,
    "DELETE",
  );
}

/** Asks whoever has the code at hand to bring the map up to date. */
export async function askForMap(form: FormData): Promise<void> {
  await change(
    `/v1/projects/${encodeURIComponent(String(form.get("project") ?? ""))}/map/state`,
    "POST",
    { asked: true },
  );
}

/** Where the tickets of a repository go; empty is back to the usual. */
export async function chooseTickets(form: FormData): Promise<void> {
  const [connectorId, ...target] = String(form.get("place") ?? "").split(" ");
  await change(
    `/v1/projects/${encodeURIComponent(String(form.get("project") ?? ""))}`,
    "PATCH",
    {
      tickets: connectorId ? { connectorId, target: target.join(" ") } : null,
    },
  );
}
