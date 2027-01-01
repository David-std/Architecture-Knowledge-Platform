import { beforeAll, describe, expect, it, vi } from "vitest";
import { languageShares, loadDictionaries } from "../src/lexicon.js";
import { LocalQueryTranslator } from "../src/local-query-translator.js";
import { validateQueryTransformationResult } from "../src/query-transform.js";
import { wordsOf } from "../src/words.js";

const SPANISH = "¿Cuándo se puede devolver una compra?";
const ENGLISH = "When can a purchase be returned?";

describe("a question said in the language of the documents", () => {
  // About a second, more when every suite starts at once.
  beforeAll(() => loadDictionaries(), 60_000);

  it("is said in it, and the question is left as it was", async () => {
    const translate = vi.fn(async () => ` ${ENGLISH} `);
    const result = await new LocalQueryTranslator({ translate }).transform({
      originalQuery: SPANISH,
      languages: ["en"],
    });
    expect(translate).toHaveBeenCalledWith(SPANISH, "es", "en");
    expect(result).toMatchObject({
      originalQuery: SPANISH,
      variants: [{ ordinal: 1, query: ENGLISH, reason: "translation:en" }],
    });
    expect(() =>
      validateQueryTransformationResult(result, SPANISH),
    ).not.toThrow();
  });

  it("goes the other way too", async () => {
    const translate = vi.fn(async () => SPANISH);
    await new LocalQueryTranslator({ translate }).transform({
      originalQuery: ENGLISH,
      languages: ["es"],
    });
    expect(translate).toHaveBeenCalledWith(ENGLISH, "en", "es");
  });

  it("is not translated when the documents are in its language", async () => {
    const translate = vi.fn(async () => SPANISH);
    const { variants } = await new LocalQueryTranslator({
      translate,
    }).transform({ originalQuery: ENGLISH, languages: ["en"] });
    expect(variants).toEqual([]);
    expect(translate).not.toHaveBeenCalled();
  });

  it("is not guessed from names and identifiers, nor a pasted page", async () => {
    const translate = vi.fn(async () => "something");
    const translator = new LocalQueryTranslator({ translate });
    for (const originalQuery of ["ADR-0042 PX4417", SPANISH.repeat(20)])
      expect((await translator.transform({ originalQuery })).variants).toEqual(
        [],
      );
    expect(translate).not.toHaveBeenCalled();
  });

  it("is translated once for those who ask at the same time, and again after a failure", async () => {
    const translate = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("busy"))
      .mockResolvedValue(ENGLISH);
    const translator = new LocalQueryTranslator({ translate });
    const ask = () => translator.transform({ originalQuery: SPANISH });
    await expect(ask()).rejects.toThrow("busy");
    await Promise.all([ask(), ask()]);
    expect(translate).toHaveBeenCalledTimes(2);
  });

  it("tells the languages apart by their words", async () => {
    const dictionaries = await loadDictionaries();
    const shares = (text: string) =>
      languageShares(
        wordsOf(text).map(({ word }) => ({ word, count: 1 })),
        dictionaries,
      );
    expect(shares(SPANISH).es).toBeGreaterThan(0.8);
    expect(shares(ENGLISH).en).toBeGreaterThan(0.8);
    expect(shares("ADR-0042")).toEqual({ es: 0, en: 0 });
  });
});

describe("the terms a question says in the other language", () => {
  it("keeps those that the translation lost, and only those", async () => {
    const said = async (question: string, translation: string) =>
      (
        await new LocalQueryTranslator({
          translate: async () => translation,
        }).transform({ originalQuery: question, languages: ["en"] })
      ).variants[0]?.query;
    expect(
      await said(
        "¿Qué ventajas tiene ordenar el código con transaction script?",
        "What advantages does it have to arrange the code?",
      ),
    ).toBe(
      "What advantages does it have to arrange the code? (transaction script)",
    );
    expect(
      await said(
        "¿Qué diferencia hay entre StartingWith, EndingWith y los setters?",
        "What is the difference between StartingWith and the scores?",
      ),
    ).toBe(
      "What is the difference between StartingWith and the scores? (EndingWith, setters)",
    );
    expect(
      await said(
        "¿Para qué sirve un proxy en este proyecto?",
        "What is a proxy for in this project?",
      ),
    ).toBe("What is a proxy for in this project?");
  }, 60_000);
});
