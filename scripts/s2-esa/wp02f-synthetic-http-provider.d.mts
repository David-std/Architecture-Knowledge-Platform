export declare const FAULT_KINDS: readonly string[];
export declare function makeSyntheticHttpWriterResponse(input: {
  requestBytes: Uint8Array;
  sectionToDocument: Map<string, string>;
  sourceActorByDocument: Map<string, string>;
  callOrdinal: number;
}): Readonly<{
  scenario: string;
  responseBytes: Uint8Array;
  usesOriginalRealSourceProse: false;
  realModelCalls: 0;
  externalHttpCalls: 0;
}>;
