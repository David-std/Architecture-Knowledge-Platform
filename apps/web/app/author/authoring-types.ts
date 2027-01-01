export interface AuthorDraftState {
  spaceId: string;
  vaultId: string;
  summary: string;
  path: string;
  reason: string;
  content: string;
  updatedAt: string;
}

export interface AuthorActionState {
  phase: "EDITING" | "SUBMITTED" | "ERROR";
  reviewId?: string;
  message?: string;
}
