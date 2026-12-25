import { describe, expect, it } from "vitest";
import { installedLocalModels } from "../src/model-roles.js";

const DIGEST = "a".repeat(64);

describe("installedLocalModels", () => {
  it("lists what each allowed local server has and skips one that is off", async () => {
    const asked: string[] = [];
    const fetchImpl = (async (url: string) => {
      asked.push(String(url));
      if (String(url).includes(":11439")) throw new Error("ECONNREFUSED");
      return Response.json({
        models: [
          { name: "small:7b", digest: DIGEST },
          { name: "without-digest" },
          { name: "odd", digest: "not-a-digest" },
        ],
      });
    }) as unknown as typeof fetch;
    expect(await installedLocalModels(fetchImpl)).toEqual([
      {
        baseUrl: "http://127.0.0.1:11434",
        model: "small:7b",
        modelDigest: DIGEST,
      },
    ]);
    expect(asked.every((url) => url.startsWith("http://127.0.0.1:"))).toBe(
      true,
    );
  });
});
