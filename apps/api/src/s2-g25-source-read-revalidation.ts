import { createHash } from "node:crypto";
import {
  SourcePassageReference as SourcePassageReferenceSchema,
  type SourcePassageReference,
  type SourceDiscovery,
} from "@akp/contracts";
import type { Postgres } from "@akp/postgres";
import type { Actor } from "./auth.js";
import { sourceDiscoveryStillReadable } from "./source-passage-candidates.js";

const sha = (x: Uint8Array | string): string =>
  createHash("sha256").update(x).digest("hex");
const hex = /^[a-f0-9]{64}$/u;
const section = /^SECTION[1-9][0-9]*$/u;

/**
 * Optional G25 adapter to the EXISTING governed SOURCE actor/vault/revision
 * permission check. The caller must bind one frozen SECTION to a pinned SOURCE
 * reference and provide the same raw object-store re-reader already used by
 * its authenticated Writer route. It is not a new read permission or API.
 */
export interface S2G25AuthorizedSourceSection {
  readonly sectionId: string;
  readonly originalSha256: string;
  readonly reference: SourcePassageReference;
}
export interface S2G25LiveSourceOriginal {
  readonly sourceSha256: string;
  readonly originalUtf8: Uint8Array;
}
export interface S2G25LiveSourceScope {
  readonly db: Postgres;
  readonly actor: Actor;
  readonly spaceId: string;
  readonly question: string;
  readonly questionSha256: string;
  readonly requestSha256: string;
  readonly discovery: SourceDiscovery;
  readonly sections: readonly S2G25AuthorizedSourceSection[];
  /**
   * This function MUST use a trusted store/DB original reader (not model or
   * context text), scoped to this actor/space and exact SourcePassageReference.
   * It is invoked after sourceDiscoveryStillReadable on EACH check.
   */
  readonly reReadCurrentRawSource: (
    ref: SourcePassageReference,
  ) => Promise<S2G25LiveSourceOriginal | null>;
}

export interface S2G25LiveSourceCheck {
  (claim: {
    readonly sectionId: string;
    readonly originalSha256: string;
    readonly questionSha256: string;
    readonly requestSha256: string;
  }): Promise<boolean>;
}

/**
 * Fail-closed API bridge. Unlike a generic mock callback, this executes
 * sourceDiscoveryStillReadable's real checks on CURRENT grants/revisions.
 * It also requires an independently retrieved original object SHA match.
 * None of this asserts semantic entailment or grants production admission.
 */
export function createS2G25LiveSourceRevalidator(
  scope: S2G25LiveSourceScope,
): S2G25LiveSourceCheck {
  if (
    !scope ||
    !scope.db ||
    !scope.actor ||
    !scope.spaceId?.trim() ||
    !scope.question?.trim() ||
    !hex.test(scope.questionSha256) ||
    scope.questionSha256 !== sha(scope.question) ||
    !hex.test(scope.requestSha256) ||
    !scope.discovery ||
    scope.discovery.status !== "SEARCHED" ||
    !Array.isArray(scope.discovery.references) ||
    !scope.discovery.references.length ||
    !Array.isArray(scope.sections) ||
    !scope.sections.length ||
    scope.sections.length > 16 ||
    typeof scope.reReadCurrentRawSource !== "function"
  )
    throw new Error("S2_G25_SOURCE_SCOPE_NOT_PINNED");
  const selected = new Map<string, S2G25AuthorizedSourceSection>();
  const refs = scope.discovery.references;
  for (const item of scope.sections) {
    if (
      !item ||
      !section.test(item.sectionId) ||
      selected.has(item.sectionId) ||
      !hex.test(item.originalSha256) ||
      !SourcePassageReferenceSchema.safeParse(item.reference).success ||
      item.reference.sourceSha256 !== item.originalSha256 ||
      !refs.some(
        (ref) => JSON.stringify(ref) === JSON.stringify(item.reference),
      )
    )
      throw new Error("S2_G25_SECTION_OR_SOURCE_REFERENCE_INVALID");
    selected.set(item.sectionId, item);
  }
  return async (identity): Promise<boolean> => {
    if (
      !identity ||
      identity.questionSha256 !== scope.questionSha256 ||
      identity.requestSha256 !== scope.requestSha256 ||
      !section.test(identity.sectionId) ||
      !hex.test(identity.originalSha256)
    )
      return false;
    const actual = selected.get(identity.sectionId);
    if (!actual || actual.originalSha256 !== identity.originalSha256)
      return false;
    try {
      // A cached earlier allow cannot survive grant revocation, source changes,
      // or a stale artifact. The check runs for EVERY invocation.
      if (
        !(await sourceDiscoveryStillReadable(
          scope.db,
          scope.actor,
          scope.spaceId,
          scope.question,
          scope.discovery,
        ))
      )
        return false;
      const latest = await scope.reReadCurrentRawSource(actual.reference);
      if (
        !latest ||
        !(latest.originalUtf8 instanceof Uint8Array) ||
        latest.originalUtf8.length < 1 ||
        latest.originalUtf8.length > 2_000_000 ||
        latest.sourceSha256 !== identity.originalSha256 ||
        sha(latest.originalUtf8) !== identity.originalSha256
      )
        return false;
      // Model decisions never authorize a new SOURCE read.
      return true;
    } catch {
      return false;
    }
  };
}
