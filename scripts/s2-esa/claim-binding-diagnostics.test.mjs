import test from "node:test";
import assert from "node:assert/strict";
import { diagnoseClaimBindingSurface } from "./claim-binding-diagnostics.mjs";

const sections = new Map([
  ["SECTION1", "sourceA"],
  ["SECTION2", "sourceB"],
]);
const actors = new Map([
  ["sourceA", "Ari"],
  ["sourceB", "Bex"],
]);
const run = (
  statements,
  sectionToDocument = sections,
  sourceActorByDocument = actors,
) =>
  diagnoseClaimBindingSurface({
    statements,
    sectionToDocument,
    sourceActorByDocument,
  });

test("valid actor/citation surfaces remain diagnostic and non-admitting", () => {
  const d = run([
    { citationId: "SECTION1", text: "Ari updated the log." },
    { citationId: "SECTION2", text: "Bex signed the file." },
  ]);
  assert.equal(d.boundActorPresentCount, 2);
  assert.equal(d.hasStructuralFailure, false);
  assert.equal(d.semanticEntailmentVerified, false);
  assert.equal(d.productionAdmissionAllowed, false);
});

test("unknown citation and missing actor are classified separately", () => {
  const d = run([
    { citationId: "SECTION8", text: "Ari updated the log." },
    { citationId: "SECTION1", text: "The log was updated." },
    { citationId: "SECTION2", text: "Bex signed the file." },
  ]);
  assert.deepEqual(d.unknownCitationPositions, [1]);
  assert.deepEqual(d.actorAbsentFromClaimPositions, [2]);
  assert.equal(d.boundActorPresentCount, 1);
  assert.equal(d.hasStructuralFailure, true);
});

test("unknown authoritative actor mapping is neither a model hallucination nor an answer", () => {
  const d = run(
    [{ citationId: "SECTION2", text: "Bex signed." }],
    sections,
    new Map([["sourceA", "Ari"]]),
  );
  assert.deepEqual(d.missingAuthoritativeActorPositions, [1]);
  assert.deepEqual(d.unknownCitationPositions, []);
  assert.equal(d.hasStructuralFailure, true);
});

test("malformed claims fail closed and reports contain no source text", () => {
  const input = [
    { citationId: "SECTION1", text: "Ari private sensitive text" },
    { citationId: 42, text: "Ari invalid" },
  ];
  const d = run(input);
  assert.deepEqual(d.otherInvalidClaimPositions, [2]);
  const serialized = JSON.stringify(d);
  assert.equal(serialized.includes("private sensitive"), false);
  assert.equal(serialized.includes("Ari"), false);
  assert.equal(serialized.includes("SECTION1"), false);
  assert.throws(
    () => run([], "unsafe"),
    /S2_ESA_BINDING_DIAGNOSTIC_INVALID_INPUT/,
  );
  assert.throws(
    () => run(Array.from({ length: 65 }, () => ({}))),
    /CLAIM_COUNT_LIMIT/,
  );
});

test("surface substring matching does not establish semantic truth", () => {
  const d = run([
    { citationId: "SECTION1", text: "Ari did not update the log." },
  ]);
  assert.equal(d.hasStructuralFailure, false);
  assert.equal(d.semanticEntailmentVerified, false);
  assert.equal(d.independentHumanGoldVerified, false);
});
