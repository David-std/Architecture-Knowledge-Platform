/**
 * Evaluation-only decomposition of the G249 composite actor/citation flag.
 * No semantic entailment, public answers, source bytes, names or text in output.
 */
function fail(code) {
  throw new Error("S2_ESA_BINDING_DIAGNOSTIC_" + code);
}

export function diagnoseClaimBindingSurface({
  statements,
  sectionToDocument,
  sourceActorByDocument,
}) {
  if (
    !Array.isArray(statements) ||
    !(sectionToDocument instanceof Map) ||
    !(sourceActorByDocument instanceof Map)
  ) {
    fail("INVALID_INPUT");
  }
  if (statements.length > 64) fail("CLAIM_COUNT_LIMIT");

  const classification = {
    schema: "akp.s2.esa.claim-binding-surface-diagnostic.v1",
    claimCount: statements.length,
    boundActorPresentCount: 0,
    unknownCitationPositions: [],
    missingAuthoritativeActorPositions: [],
    actorAbsentFromClaimPositions: [],
    otherInvalidClaimPositions: [],
    hasStructuralFailure: false,
    semanticEntailmentVerified: false,
    independentHumanGoldVerified: false,
    productionAdmissionAllowed: false,
  };

  for (let i = 0; i < statements.length; i++) {
    const claim = statements[i];
    const position = i + 1;
    if (
      !claim ||
      typeof claim.text !== "string" ||
      typeof claim.citationId !== "string" ||
      claim.text.length > 65536 ||
      claim.citationId.length > 200
    ) {
      classification.otherInvalidClaimPositions.push(position);
      continue;
    }

    const document = sectionToDocument.get(claim.citationId);
    if (typeof document !== "string" || !document) {
      classification.unknownCitationPositions.push(position);
      continue;
    }
    const actor = sourceActorByDocument.get(document);
    if (typeof actor !== "string" || !actor) {
      classification.missingAuthoritativeActorPositions.push(position);
      continue;
    }
    if (!claim.text.includes(actor)) {
      classification.actorAbsentFromClaimPositions.push(position);
      continue;
    }
    classification.boundActorPresentCount++;
  }
  classification.hasStructuralFailure =
    classification.unknownCitationPositions.length > 0 ||
    classification.missingAuthoritativeActorPositions.length > 0 ||
    classification.actorAbsentFromClaimPositions.length > 0 ||
    classification.otherInvalidClaimPositions.length > 0;
  return Object.freeze(classification);
}
