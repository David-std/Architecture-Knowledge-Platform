import { describe, expect, it } from "vitest";
import { stepStates } from "./steps";

describe("stepStates", () => {
  it("offers one next step and never marks a person's step as done", () => {
    expect(stepStates([false, false, false])).toEqual([
      "next",
      "later",
      "later",
      "later",
      "later",
    ]);
    expect(stepStates([true, true, false])).toEqual([
      "done",
      "done",
      "next",
      "later",
      "later",
    ]);
    expect(stepStates([true, true, true])).toEqual([
      "done",
      "done",
      "done",
      "next",
      "later",
    ]);
  });

  it("keeps what is already there even when an earlier step is missing", () => {
    expect(stepStates([false, true, true]).slice(0, 3)).toEqual([
      "next",
      "done",
      "done",
    ]);
  });
});
