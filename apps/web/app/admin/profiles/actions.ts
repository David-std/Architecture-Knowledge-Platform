"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { akp } from "../../../lib/api";
import { withKind, withRelation, type Profile } from "../../../lib/profile";
import { errorCode } from "../../../lib/settings";

const said = (form: FormData, name: string) =>
  String(form.get(name) ?? "").trim();

/**
 * Adds a kind of knowledge or of relation to the profile of a base. The new
 * version is tried on its documents first and only used when nothing written
 * has to change.
 */
export async function extendProfile(form: FormData): Promise<void> {
  const scope = {
    spaceId: said(form, "spaceId"),
    vaultId: said(form, "vaultId"),
  };
  let code = "ADDED";
  try {
    const { active, revisions } = await akp<{
      revisions: Array<{ version: string }>;
      active: { revisionId: string | null; profile: Profile };
    }>(`/v1/schema/profiles?${new URLSearchParams(scope).toString()}`);
    const taken = revisions.map(({ version }) => version);
    const name = said(form, "name");
    const profile =
      said(form, "what") === "relation"
        ? withRelation(active.profile, name, taken)
        : withKind(active.profile, name, said(form, "like"), taken);
    if (!profile) code = "NAME_TAKEN";
    else {
      const tried = await akp<{
        id: string;
        profileRevisionId: string;
        candidateHash: string;
        corpusRevision: string;
        compatibilityClass: string;
      }>("/v1/schema/dry-run", {
        method: "POST",
        body: JSON.stringify({
          ...scope,
          profile,
          ...(active.revisionId
            ? { supersedesRevisionId: active.revisionId }
            : {}),
        }),
      });
      if (tried.compatibilityClass !== "NON_BREAKING") code = "NOT_SAFE";
      else
        await akp("/v1/schema/activate", {
          method: "POST",
          body: JSON.stringify({
            ...scope,
            profileRevisionId: tried.profileRevisionId,
            dryRunId: tried.id,
            expectedProfileHash: tried.candidateHash,
            expectedCorpusRevision: tried.corpusRevision,
          }),
        });
    }
  } catch (error) {
    code = errorCode(error);
  }
  revalidatePath("/admin/profiles");
  redirect(
    `/admin/profiles?vaultId=${encodeURIComponent(scope.vaultId)}&resultado=${encodeURIComponent(code)}`,
  );
}
