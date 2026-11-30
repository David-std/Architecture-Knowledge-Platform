export interface ClaimBindingSurfaceDiagnosis {
  readonly schema: "akp.s2.esa.claim-binding-surface-diagnostic.v1";
  readonly claimCount: number;
  readonly boundActorPresentCount: number;
  readonly unknownCitationPositions: number[];
  readonly missingAuthoritativeActorPositions: number[];
  readonly actorAbsentFromClaimPositions: number[];
  readonly otherInvalidClaimPositions: number[];
  readonly hasStructuralFailure: boolean;
  readonly semanticEntailmentVerified: false;
  readonly independentHumanGoldVerified: false;
  readonly productionAdmissionAllowed: false;
}
export declare function diagnoseClaimBindingSurface(input: {
  statements: Array<{ text: string; citationId: string }>;
  sectionToDocument: Map<string, string>;
  sourceActorByDocument: Map<string, string>;
}): ClaimBindingSurfaceDiagnosis;
