import { describe, expect, it } from "vitest";
import { addToList } from "./list-field";

describe("addToList", () => {
  it("adds each line once and ignores blanks", () => {
    expect(addToList(["a"], " b \n\na\nc")).toEqual(["a", "b", "c"]);
    expect(addToList(["a"], "   ")).toEqual(["a"]);
  });
});
