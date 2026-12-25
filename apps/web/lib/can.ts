import { cache } from "react";
import { akpOptional } from "./api";
import { may, type SignedIn } from "./permissions";

/** Read once for each page, however many parts of it ask. */
const signedIn = cache(() => akpOptional<SignedIn>("/v1/operator/me"));

/**
 * Whether to offer something to whoever looks at a page, in a space or in
 * any of theirs. The API decides again when it is used.
 */
export async function can(
  permission: string,
  spaceId?: string | null,
): Promise<boolean> {
  const me = await signedIn();
  return me ? may(me, permission, spaceId) : false;
}
