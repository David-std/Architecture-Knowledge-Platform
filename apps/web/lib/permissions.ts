/** The signed-in person, as the API describes them. */
export interface SignedIn {
  actor: {
    memberships: ReadonlyArray<{
      spaceId: string;
      permissions: readonly string[];
    }>;
  } | null;
}

/**
 * Whether to offer an action at all. Only for not showing what would be
 * refused: the API decides again, for the exact base, when it is used.
 */
export const may = (
  me: SignedIn,
  permission: string,
  spaceId?: string | null,
): boolean =>
  (me.actor?.memberships ?? []).some(
    (membership) =>
      (!spaceId || membership.spaceId === spaceId) &&
      membership.permissions.includes(permission),
  );
