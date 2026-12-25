import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { ENGLISH } from "./i18n-en";

/**
 * The console in Spanish, the language it is written in, or in English.
 * Only its own words are translated: documents, proposals and names given by
 * people are shown as they were written.
 */
export const LOCALES = ["es", "en"] as const;
export type Locale = (typeof LOCALES)[number];
export const LOCALE_COOKIE = "akp_locale";

const isLocale = (value: unknown): value is Locale =>
  LOCALES.includes(value as Locale);

/** The first language of the browser that the console speaks. */
export function preferredLocale(header: string | null | undefined): Locale {
  const wanted = (header ?? "")
    .split(",")
    .map((part) => {
      const [tag = "", ...rest] = part.trim().split(";");
      const quality = rest.find((item) => item.trim().startsWith("q="));
      return {
        language: tag.toLowerCase().split("-")[0],
        quality: quality ? Number(quality.trim().slice(2)) : 1,
      };
    })
    .filter(({ language, quality }) => isLocale(language) && quality > 0)
    .sort((left, right) => right.quality - left.quality)[0]?.language;
  return isLocale(wanted) ? wanted : "es";
}

/**
 * The language of this request, or of the page in the browser. It is read
 * where Next keeps the request, because text is also written by plain
 * functions, which cannot wait for `cookies()`.
 */
export function locale(): Locale {
  if (typeof document !== "undefined")
    return document.documentElement.lang === "en" ? "en" : "es";
  const store = workUnitAsyncStorage.getStore();
  if (store?.type !== "request") return "es";
  const chosen = store.cookies.get(LOCALE_COOKIE)?.value;
  return isLocale(chosen)
    ? chosen
    : preferredLocale(store.headers.get("accept-language"));
}

/**
 * Text of the console: t("Guardar") or t`hace ${n} min`, whose key is
 * "hace {0} min". A test checks that every key has its translation.
 */
export function t(
  text: string | TemplateStringsArray,
  ...values: unknown[]
): string {
  const key =
    typeof text === "string"
      ? text
      : text.reduce((all, part, index) => `${all}{${index - 1}}${part}`);
  let said = key;
  if (locale() === "en") {
    const bare = key.trim();
    if (Object.hasOwn(ENGLISH, bare))
      said = key.replace(bare, () => ENGLISH[bare]!);
  }
  return values.length
    ? said.replace(/\{(\d+)\}/gu, (_, index) => String(values[Number(index)]))
    : said;
}

/**
 * A table of texts kept by a module. The module is read once for everyone,
 * so the table is made again for each language and answers in the current one.
 */
export function localized<T extends object>(make: () => T): T {
  const made: Partial<Record<Locale, T>> = {};
  const now = () => (made[locale()] ??= make());
  return new Proxy(make(), {
    // A table can also be a function that looks into one.
    apply: (_, self, given) =>
      Reflect.apply(now() as (...given: unknown[]) => unknown, self, given),
    get(_, name) {
      const table = now();
      const value = Reflect.get(table, name, table) as unknown;
      return typeof value === "function" &&
        (table instanceof Map || table instanceof Set)
        ? value.bind(table)
        : value;
    },
    has: (_, name) => Reflect.has(now(), name),
    ownKeys: () => Reflect.ownKeys(now()),
    getOwnPropertyDescriptor: (_, name) =>
      Reflect.getOwnPropertyDescriptor(now(), name),
  });
}
