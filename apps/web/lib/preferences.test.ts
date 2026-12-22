import { afterEach, describe, expect, it, vi } from "vitest";
import { readPreference, writePreference } from "./preferences";

function browser(store: Record<string, string>, blocked = false) {
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => {
        if (blocked) throw new Error("blocked");
        return store[key] ?? null;
      },
      setItem: (key: string, value: string) => {
        if (blocked) throw new Error("blocked");
        store[key] = value;
      },
    },
    dispatchEvent: () => true,
  });
}

afterEach(() => vi.unstubAllGlobals());

describe("personal starting values", () => {
  it("answers from reviewed knowledge unless the person says otherwise", () => {
    browser({});
    expect(readPreference("reviewedOnly")).toBe(true);
    expect(readPreference("localModelsOnly")).toBe(false);
    writePreference("reviewedOnly", false);
    expect(readPreference("reviewedOnly")).toBe(false);
  });

  it("falls back to the safe default when storage is blocked", () => {
    browser({}, true);
    expect(() => writePreference("reviewedOnly", false)).not.toThrow();
    expect(readPreference("reviewedOnly")).toBe(true);
  });
});
