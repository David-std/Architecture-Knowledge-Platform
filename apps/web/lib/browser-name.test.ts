import { describe, expect, it } from "vitest";
import { browserName } from "./browser-name";

describe("browserName", () => {
  it("says which browser and system, the more precise name first", () => {
    const chrome =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";
    expect(browserName(chrome)).toBe("Chrome en Windows");
    expect(browserName(`${chrome} Edg/140.0`)).toBe("Edge en Windows");
    expect(
      browserName(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile Safari/604.1",
      ),
    ).toBe("Safari en iPhone");
  });

  it("does not guess", () => {
    expect(browserName(null)).toBe("Navegador sin identificar");
    expect(browserName("node")).toBe("Navegador sin identificar");
  });
});
