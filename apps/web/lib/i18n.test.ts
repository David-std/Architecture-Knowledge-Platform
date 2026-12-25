import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { localized, preferredLocale, t } from "./i18n";
import { ENGLISH } from "./i18n-en";
import { consoleTexts } from "./i18n-texts";

const inEnglish = () =>
  vi.stubGlobal("document", { documentElement: { lang: "en" } });
afterEach(() => vi.unstubAllGlobals());

describe("the languages of the console", () => {
  const { keys, untranslated } = consoleTexts(path.resolve(process.cwd()));

  it("has every text in English, and none that is no longer used", () => {
    const missing = [...keys].filter(([key]) => !Object.hasOwn(ENGLISH, key));
    expect(missing).toEqual([]);
    expect(Object.keys(ENGLISH).filter((key) => !keys.has(key))).toEqual([]);
  });

  it("keeps in English every value that a text carries", () => {
    const values = (text: string) =>
      [...new Set(text.match(/\{\d+\}/gu) ?? [])].sort();
    const changed = Object.entries(ENGLISH).filter(
      ([spanish, english]) => values(spanish).join() !== values(english).join(),
    );
    expect(changed).toEqual([]);
  });

  it("leaves no Spanish written outside a translation", () => {
    expect(untranslated).toEqual([]);
  });

  it("chooses the first language of the browser that it speaks", () => {
    expect(preferredLocale("en-GB,en;q=0.9,es;q=0.8")).toBe("en");
    expect(preferredLocale("fr-FR,es;q=0.7,en;q=0.3")).toBe("es");
    expect(preferredLocale("de")).toBe("es");
    expect(preferredLocale(null)).toBe("es");
  });

  it("puts values in place without reading them as text", () => {
    expect(t`Guardar ${"{0} $&"}`).toBe("Guardar {0} $&");
    expect(t("Guardar")).toBe("Guardar");
    inEnglish();
    expect(t("Guardar")).toBe("Save");
    expect(t(" Guardar ")).toBe(" Save ");
    expect(t("Un documento de alguien")).toBe("Un documento de alguien");
  });

  it("answers from a module's table in the language of the moment", () => {
    const table = localized(() => ({ save: t("Guardar") }));
    const list = localized(() => [t("Guardar")]);
    const look = localized(() => {
      const words = { save: t("Guardar") };
      return (key: "save") => words[key];
    });
    expect([table.save, list[0], look("save")]).toEqual(
      Array(3).fill("Guardar"),
    );
    inEnglish();
    expect([table.save, ...list, look("save")]).toEqual(Array(3).fill("Save"));
    expect({ ...table }).toEqual({ save: "Save" });
    expect(Object.hasOwn(table, "save")).toBe(true);
  });
});
