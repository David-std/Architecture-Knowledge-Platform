import type { AuthorDraftState } from "./authoring-types";

export const AUTHOR_RECOVERY_STORAGE_KEY = "akp.author.recovery.v1";

export function parseAuthorRecovery(
  value: string | null,
): AuthorDraftState | null {
  if (!value) return null;
  try {
    const candidate = JSON.parse(value) as Partial<AuthorDraftState>;
    if (
      typeof candidate.spaceId !== "string" ||
      typeof candidate.vaultId !== "string" ||
      typeof candidate.summary !== "string" ||
      typeof candidate.path !== "string" ||
      typeof candidate.reason !== "string" ||
      typeof candidate.content !== "string" ||
      typeof candidate.updatedAt !== "string"
    ) {
      return null;
    }
    return {
      spaceId: candidate.spaceId,
      vaultId: candidate.vaultId,
      summary: candidate.summary,
      path: candidate.path,
      reason: candidate.reason,
      content: candidate.content,
      updatedAt: candidate.updatedAt,
    };
  } catch {
    return null;
  }
}

export function serializeAuthorRecovery(
  value: Omit<AuthorDraftState, "updatedAt">,
  now = new Date(),
): string {
  return JSON.stringify({
    ...value,
    updatedAt: now.toISOString(),
  } satisfies AuthorDraftState);
}

export const AUTHOR_SAVED_STORAGE_KEY = "akp.author.saved.v1";

/** A draft already saved in the base and not yet sent, with what it says. */
export interface SavedDraft {
  reviewId: string;
  headCommit?: string;
  draft: AuthorDraftState;
}

/**
 * The saved draft this tab was about to send. Kept for the tab only, so a
 * reload lands on the same step instead of on an empty form.
 */
export function parseSavedDraft(raw: string | null): SavedDraft | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<SavedDraft> | null;
    const draft = parseAuthorRecovery(JSON.stringify(value?.draft ?? null));
    if (!draft || typeof value?.reviewId !== "string" || !value.reviewId)
      return null;
    return {
      reviewId: value.reviewId,
      ...(typeof value.headCommit === "string"
        ? { headCommit: value.headCommit }
        : {}),
      draft,
    };
  } catch {
    return null;
  }
}
