import { describe, expect, it } from "vitest";
import { cannotSeePictures, installedLocalModels } from "../src/model-roles.js";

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

  it("says what each is for, and which can see", async () => {
    const digest = (letter: string) => letter.repeat(64);
    const fetchImpl = (async (url: string) =>
      Response.json({
        models: String(url).includes(":11439")
          ? []
          : [
              {
                name: "vectors",
                digest: digest("a"),
                capabilities: ["embedding"],
              },
              {
                name: "words",
                digest: digest("b"),
                capabilities: ["completion"],
              },
              {
                name: "eyes",
                digest: digest("c"),
                capabilities: ["completion", "vision"],
              },
              { name: "older-server", digest: digest("d") },
            ],
      })) as unknown as typeof fetch;
    const found = await installedLocalModels(fetchImpl);
    expect(
      found.map(({ model, seesPictures, uses }) => [model, seesPictures, uses]),
    ).toEqual([
      ["vectors", false, ["VECTORS"]],
      ["words", false, ["WRITING"]],
      ["eyes", true, ["WRITING"]],
      ["older-server", undefined, undefined],
    ]);
    const blind = await Promise.all(
      found.map(({ model, modelDigest, baseUrl }) =>
        cannotSeePictures(
          { providerKind: "OLLAMA_LOCAL", model, modelDigest, baseUrl },
          fetchImpl,
        ),
      ),
    );
    expect(blind).toEqual([true, true, false, false]);
  });
});
