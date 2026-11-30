import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  makeSyntheticHttpWriterResponse,
  FAULT_KINDS,
} from "./wp02f-synthetic-http-provider.mjs";
import { freezeSyntheticCase } from "./wp02e-provider-fault-probe.mjs";
import { observeS2AtomicNativeWriter } from "../../packages/evaluation/dist/index.js";
import { diagnoseClaimBindingSurface } from "./claim-binding-diagnostics.mjs";

const sha = (value) => createHash("sha256").update(value).digest("hex");

test("WP02F has eight general, ordinal-based fault kinds, without case/family lookups", () => {
  assert.equal(FAULT_KINDS.length, 8);
  const f = freezeSyntheticCase();
  for (let i = 0; i < 16; i++) {
    const a = makeSyntheticHttpWriterResponse({
      requestBytes: f.built.requestBytes,
      sectionToDocument: f.sectionToDocument,
      sourceActorByDocument: f.sourceActorByDocument,
      callOrdinal: i,
    });
    assert.equal(a.scenario, FAULT_KINDS[i % FAULT_KINDS.length]);
    assert.equal(a.realModelCalls, 0);
    assert.equal(a.externalHttpCalls, 0);
    assert.ok(a.responseBytes instanceof Uint8Array);
  }
});

test("real compiled Writer parser handles each injected request without real model", () => {
  const f = freezeSyntheticCase();
  const results = FAULT_KINDS.map((scenario, i) => {
    const injected = makeSyntheticHttpWriterResponse({
      requestBytes: f.built.requestBytes,
      sectionToDocument: f.sectionToDocument,
      sourceActorByDocument: f.sourceActorByDocument,
      callOrdinal: i,
    });
    const observation = observeS2AtomicNativeWriter(
      f.built.freeze,
      f.built.requestBytes,
      injected.responseBytes,
    );
    assert.equal(injected.scenario, scenario);
    assert.equal(observation.releaseGateAccepted, false);
    assert.equal(observation.allClaimsSemanticallyVerified, false);
    return observation;
  });
  assert.equal(results[0].status, "STRUCTURALLY_VALID");
  assert.equal(results[1].reason, "CLAIM_CITATION_UNAUTHORIZED");
  assert.equal(results[2].status, "STRUCTURALLY_VALID"); // actor omission requires private gate
  assert.equal(results[3].status, "REJECTED"); // malformed shape
  assert.equal(results[4].reason, "OUTPUT_NOT_JSON");
  assert.equal(results[5].reason, "CLAIM_CITATION_UNAUTHORIZED");
  assert.equal(results[6].reason, "EXACT_ABSTENTION");
  assert.equal(results[7].status, "STRUCTURALLY_VALID"); // actor-present negation NOT entailment
});

test("private diagnosis distinguishes unauthorized citation, actor omission and malformed shape", () => {
  const f = freezeSyntheticCase();
  const diag = (i) => {
    const injected = makeSyntheticHttpWriterResponse({
      requestBytes: f.built.requestBytes,
      sectionToDocument: f.sectionToDocument,
      sourceActorByDocument: f.sourceActorByDocument,
      callOrdinal: i,
    });
    const decoded = JSON.parse(
      new TextDecoder().decode(injected.responseBytes),
    );
    try {
      const payload = JSON.parse(decoded.message.content);
      return diagnoseClaimBindingSurface({
        statements: payload.statements,
        sectionToDocument: f.sectionToDocument,
        sourceActorByDocument: f.sourceActorByDocument,
      });
    } catch {
      return null;
    }
  };
  assert.deepEqual(diag(1).unknownCitationPositions, [1]);
  assert.deepEqual(diag(2).actorAbsentFromClaimPositions, [1]);
  assert.deepEqual(diag(3).otherInvalidClaimPositions, [1]);
  assert.deepEqual(diag(5).unknownCitationPositions, [2]);
  assert.deepEqual(diag(5).actorAbsentFromClaimPositions, [1]);
  assert.equal(diag(4), null);
  assert.equal(diag(0).hasStructuralFailure, false);
});

test("source actor missing or wrong context fails closed before model-shaped reply", () => {
  const f = freezeSyntheticCase();
  const invalid = {
    requestBytes: f.built.requestBytes,
    sectionToDocument: new Map(),
    sourceActorByDocument: f.sourceActorByDocument,
    callOrdinal: 0,
  };
  assert.throws(
    () => makeSyntheticHttpWriterResponse(invalid),
    /FIRST_CITATION_ACTOR_NOT_BOUND/,
  );
  assert.throws(
    () =>
      makeSyntheticHttpWriterResponse({
        ...invalid,
        sectionToDocument: f.sectionToDocument,
        callOrdinal: -1,
      }),
    /ORDINAL_INVALID/,
  );
  assert.throws(
    () =>
      makeSyntheticHttpWriterResponse({
        ...invalid,
        sectionToDocument: f.sectionToDocument,
        requestBytes: new TextEncoder().encode("{}"),
      }),
    /FROZEN_CITATION_SCHEMA_REQUIRED/,
  );
});

test("the provider does not claim semantic validity even when actor is present", () => {
  const f = freezeSyntheticCase();
  const r = makeSyntheticHttpWriterResponse({
    requestBytes: f.built.requestBytes,
    sectionToDocument: f.sectionToDocument,
    sourceActorByDocument: f.sourceActorByDocument,
    callOrdinal: 7,
  });
  const observed = observeS2AtomicNativeWriter(
    f.built.freeze,
    f.built.requestBytes,
    r.responseBytes,
  );
  assert.equal(observed.status, "STRUCTURALLY_VALID");
  assert.equal(observed.allClaimsSemanticallyVerified, false);
  assert.equal(observed.releaseGateAccepted, false);
  assert.equal(sha(r.responseBytes).length, 64);
});
