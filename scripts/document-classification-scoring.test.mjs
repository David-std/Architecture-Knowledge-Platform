import assert from "node:assert/strict";
import test from "node:test";
import {
  isExactSet,
  isPrimaryCorrect,
  primaryKind,
} from "./document-classification-scoring.mjs";

const prediction = (selected, labels = selected) => ({
  id: "doc",
  selected,
  labels: labels.map((kind, index) => ({ kind, score: 0.9 - index * 0.1 })),
});

test("the primary label is the first selected label by confidence", () => {
  assert.equal(primaryKind(prediction(["b", "a"])), "b");
  assert.equal(primaryKind(prediction([], ["a"])), null);
  // An unselected higher label is not the primary.
  assert.equal(primaryKind(prediction(["b"], ["a", "b"])), "b");
});

test("primary correct compares the gold primary only", () => {
  const gold = { id: "doc", kinds: ["design", "evaluation"] };
  assert.equal(isPrimaryCorrect(gold, prediction(["design"])), true);
  assert.equal(
    isPrimaryCorrect(gold, prediction(["design", "guide"])),
    true,
    "an extra wrong label does not change the primary",
  );
  assert.equal(
    isPrimaryCorrect(gold, prediction(["evaluation", "design"])),
    false,
    "the gold's second kind is not its primary",
  );
  assert.equal(isPrimaryCorrect(gold, prediction([])), false);
});

test("a document without a kind is correct only when nothing is selected", () => {
  const none = { id: "doc", kinds: [] };
  assert.equal(isPrimaryCorrect(none, prediction([])), true);
  assert.equal(isPrimaryCorrect(none, prediction(["guide"])), false);
  assert.equal(isExactSet(none, prediction([])), true);
  assert.equal(isExactSet(none, prediction(["guide"])), false);
});

test("exact set counts a second label only when the gold has it", () => {
  const single = { id: "doc", kinds: ["design"] };
  const pair = { id: "doc", kinds: ["design", "evaluation"] };
  assert.equal(isExactSet(single, prediction(["design"])), true);
  assert.equal(isExactSet(single, prediction(["design", "evaluation"])), false);
  assert.equal(isExactSet(pair, prediction(["evaluation", "design"])), true);
  assert.equal(isExactSet(pair, prediction(["design"])), false);
});
