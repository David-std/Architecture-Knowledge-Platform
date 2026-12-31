import { describe, expect, it } from "vitest";
import { modelThreads } from "../src/model-threads.js";

describe("processors of a local model", () => {
  it("leaves most of the computer to whoever uses it", () => {
    expect(modelThreads(undefined, 32)).toBe(4);
    expect(modelThreads("", 6)).toBe(3);
    expect(modelThreads(undefined, 1)).toBe(1);
  });

  it("takes those the administrator says", () => {
    expect(modelThreads("12", 32)).toBe(12);
    expect(modelThreads("many", 32)).toBe(4);
    expect(modelThreads("0", 32)).toBe(4);
  });
});
