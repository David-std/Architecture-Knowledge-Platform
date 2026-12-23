import { describe, expect, it } from "vitest";
import { assistants, reachOf } from "./assistants";
import { consoleAddress } from "./pass-through";

describe("connecting an assistant", () => {
  it("knows who reaches an address", () => {
    for (const address of [
      "http://127.0.0.1:3000",
      "http://localhost:3000",
      "http://[::1]:3000",
    ])
      expect(reachOf(address), address).toBe("COMPUTER");
    for (const address of [
      "http://192.168.1.20:3000",
      "https://172.20.0.4",
      "http://akp.example.com",
      "https://akp",
      "https://akp.local",
    ])
      expect(reachOf(address), address).toBe("NETWORK");
    expect(reachOf("https://akp.example.com")).toBe("INTERNET");
  });

  it("writes every command with the address of this console", () => {
    const address = "https://akp.example.com";
    for (const { id, ways } of assistants(address)) {
      const copied = ways.flatMap(({ steps }) =>
        steps.flatMap(({ copy }) =>
          !copy
            ? []
            : typeof copy.value === "string"
              ? [copy.value]
              : Object.values(copy.value),
        ),
      );
      expect(copied.length, id).toBeGreaterThan(0);
      expect(
        copied.some((text) => text.includes(address)),
        id,
      ).toBe(true);
      expect(copied.join(" "), id).not.toMatch(/127\.0\.0\.1|localhost/u);
    }
  });

  it("puts first a way that works with the address there is", () => {
    for (const { id, ways } of assistants("http://127.0.0.1:3000"))
      expect(ways[0].fromInternet, id).toBe(false);
    const cloud = assistants("https://akp.example.com").filter(
      ({ ways }) => ways[0].fromInternet,
    );
    expect(cloud.map(({ id }) => id)).toEqual(["claude", "gemini"]);
  });

  it("takes nothing but an address from the headers", () => {
    const from = (host: string, proto = "https") =>
      consoleAddress(
        new Headers({ "x-forwarded-host": host, "x-forwarded-proto": proto }),
      );
    expect(from("akp.example.com")).toBe("https://akp.example.com");
    expect(from("10.0.0.2:3000", "http")).toBe("http://10.0.0.2:3000");
    for (const host of ["a';calc;'", "a$(x)", "a`x`", "a b", "a/../b"])
      expect(from(host), host).toBe("http://127.0.0.1:3000");
  });
});
