/**
 * What a figure is of. "30 days", "S/ 1,249.90", "12 %" and "14 students" are
 * figures of different things, and only one of the same thing answers a
 * question about it. The names of units, currencies and months come from the
 * Unicode locale data of the runtime, in Spanish and English, so there is no
 * list of cases here.
 */
import { foldWord, sameRoot, wordsOf } from "./words.js";

const LOCALES = ["es", "en"] as const;
const NUMBERS = [1, 2] as const;
/** Where the same currency is written with another sign. */
const SIGN_LOCALES = [
  ...LOCALES,
  ...["AR", "BO", "CL", "CO", "CR", "ES", "MX", "PE", "UY"].map(
    (at) => `es-${at}`,
  ),
  ...["CA", "GB", "US"].map((at) => `en-${at}`),
];

/** What the units of the locale data measure, by their standard names. */
const DIMENSION_UNITS: Record<string, readonly string[]> = {
  TIME: [
    "nanosecond",
    "microsecond",
    "millisecond",
    "second",
    "minute",
    "hour",
    "day",
    "week",
    "month",
    "year",
  ],
  LENGTH: [
    "millimeter",
    "centimeter",
    "meter",
    "kilometer",
    "inch",
    "foot",
    "yard",
    "mile",
  ],
  WEIGHT: ["gram", "kilogram", "ounce", "pound", "stone"],
  VOLUME: ["milliliter", "liter", "fluid-ounce", "gallon"],
  AREA: ["acre", "hectare"],
  DATA: [
    "bit",
    "byte",
    "kilobit",
    "kilobyte",
    "megabit",
    "megabyte",
    "gigabit",
    "gigabyte",
    "terabit",
    "terabyte",
    "petabyte",
  ],
  TEMPERATURE: ["celsius", "fahrenheit", "degree"],
  PERCENT: ["percent"],
};

export type Dimension =
  | "MONEY"
  | "TIME"
  | "LENGTH"
  | "WEIGHT"
  | "VOLUME"
  | "AREA"
  | "DATA"
  | "TEMPERATURE"
  | "PERCENT";

interface Unit {
  dimension: Dimension;
  unit: string;
}

/** Names of units as written after a figure; symbols keep their capitals. */
function unitNames() {
  const words = new Map<string, Unit>();
  const symbols = new Map<string, Unit>();
  /** One letter, which is a unit only written against the figure: "30s". */
  const letters = new Map<string, Unit | null>();
  for (const [dimension, units] of Object.entries(DIMENSION_UNITS))
    for (const unit of units)
      for (const locale of LOCALES)
        for (const unitDisplay of ["long", "short", "narrow"] as const)
          for (const number of NUMBERS) {
            const name = new Intl.NumberFormat(locale, {
              style: "unit",
              unit,
              unitDisplay,
            })
              .formatToParts(number)
              .filter(({ type }) => type === "unit")
              .map(({ value }) => value.trim())
              .join(" ");
            const known = { dimension: dimension as Dimension, unit };
            if (unitDisplay === "long") words.set(foldWord(name), known);
            else if (/^\p{L}$/u.test(name)) {
              // "5m" is minutes, months or metres: nobody can tell.
              const other = letters.get(name);
              letters.set(
                name,
                other === undefined || other?.dimension === dimension
                  ? known
                  : null,
              );
            } else if (!symbols.has(name)) symbols.set(name, known);
          }
  return { words, symbols, letters };
}

function currencyNames(): { words: Set<string>; signs: Set<string> } {
  const words = new Set<string>();
  const signs = new Set<string>();
  for (const currency of Intl.supportedValuesOf("currency"))
    for (const locale of LOCALES) {
      const show = (
        currencyDisplay: "name" | "narrowSymbol" | "symbol" | "code",
        number: number,
      ) =>
        new Intl.NumberFormat(locale, {
          style: "currency",
          currency,
          currencyDisplay,
        })
          .formatToParts(number)
          .find(({ type }) => type === "currency")?.value ?? "";
      for (const number of NUMBERS) {
        // "soles peruanos", "US dollars": what is counted is the sol, the dollar.
        const name = wordsOf(show("name", number)).map(({ word }) => word);
        for (const word of locale === "es" ? name.slice(0, 1) : name.slice(-1))
          if (word.length > 2) words.add(word);
      }
      signs.add(currency);
    }
  for (const currency of Intl.supportedValuesOf("currency"))
    for (const locale of SIGN_LOCALES)
      for (const currencyDisplay of ["narrowSymbol", "symbol"] as const)
        signs.add(
          new Intl.NumberFormat(locale, {
            style: "currency",
            currency,
            currencyDisplay,
          })
            .formatToParts(1)
            .find(({ type }) => type === "currency")?.value ?? "",
        );
  signs.delete("");
  return { words, signs };
}

const once = <Value>(make: () => Value): (() => Value) => {
  let kept: { value: Value } | undefined;
  return () => (kept ??= { value: make() }).value;
};
const units = once(unitNames);
const currencies = once(currencyNames);

/** The months by their names, long and short. */
const months = once(() => {
  const names = new Set<string>();
  for (const locale of LOCALES)
    for (const month of ["long", "short"] as const)
      for (let index = 0; index < 12; index += 1) {
        const name = foldWord(
          new Intl.DateTimeFormat(locale, { month, timeZone: "UTC" }).format(
            Date.UTC(2024, index, 15),
          ),
        ).replace(/\.$/u, "");
        if (name.length > 2) names.add(name);
      }
  return names;
});

/**
 * Figures said in words. Numbers are a closed part of a language, like its
 * articles; "one" and "uno" are left out because they are mostly pronouns.
 */
const SPOKEN = new Set(
  (
    "two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen " +
    "sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty " +
    "ninety hundred thousand million billion dozen half " +
    "dos tres cuatro cinco seis siete ocho nueve diez once doce trece catorce quince " +
    "dieciseis diecisiete dieciocho diecinueve veinte treinta cuarenta cincuenta sesenta " +
    "setenta ochenta noventa cien ciento doscientos trescientos quinientos mil millon " +
    "millones docena mitad"
  ).split(" "),
);
const MULTIPLES = new Set(
  "hundred thousand million millions billion billions trillion mil millon millones billon billones".split(
    " ",
  ),
);

export interface Quantity {
  at: number;
  end: number;
  /** What it measures, or null when it counts things. */
  dimension: Dimension | null;
  unit: string | null;
  /** The words that follow it up to the end of the clause, folded. */
  counted: string[];
  /** Said in words. One of these may be a name, so it needs its thing. */
  spoken: boolean;
}

const FIGURE =
  /(?<![\p{L}\p{N}_.,-])(?<!(?<!(?<!\p{L})\p{Lu})\/)(?:[+~≈<>=±-]\s?)?(?:\d{1,3}(?: \d{3})+(?!\d)|\d+(?:[.,\u00a0\u202f']\d{3})*)(?:[.,]\d+)?(?![\p{N}_/])(?!(?:st|nd|rd|th|er|er[oa]|[ºª])(?![\p{L}]))/gu;
const CLAUSE_END = /[;:!?()|\n]|[.,](?!\d)/u;

/** The figures of a text, each with what it is of. */
export function quantitiesOf(text: string): Quantity[] {
  const { words: unitWords, symbols, letters } = units();
  const { words: moneyWords, signs } = currencies();
  const found: Quantity[] = [];
  const add = (at: number, end: number, spoken: boolean) => {
    const rest = text.slice(end, end + 120);
    const stop = rest.search(CLAUSE_END);
    const clause = stop < 0 ? rest : rest.slice(0, stop);
    let following = wordsOf(clause);
    while (following[0] && MULTIPLES.has(following[0].word))
      following = following.slice(1);
    // "2 de los meses": the article between them says nothing.
    const next = following[0];
    const symbol = /^\s?([^\s\p{N},.;:()]+)/u.exec(rest)?.[1] ?? "";
    const before =
      /([^\s\p{N}()]+)\s?[+~≈<>=±-]?$/u.exec(
        text.slice(Math.max(0, at - 6), at),
      )?.[1] ?? "";
    const letter = /^\p{L}(?![\p{L}\p{N}])/u.exec(rest)?.[0];
    const two = next && following[1] ? `${next.word} ${following[1].word}` : "";
    const measured =
      symbols.get(symbol) ??
      (letter === undefined ? undefined : letters.get(letter)) ??
      unitWords.get(two) ??
      (next && unitWords.get(next.word)) ??
      null;
    const money =
      // After a mark of emphasis too: "**$49**".
      [...before].some((_, index) => signs.has(before.slice(index))) ||
      signs.has(symbol) ||
      following.slice(0, 2).some(({ word }) => moneyWords.has(word));
    found.push({
      at,
      end,
      dimension: money ? "MONEY" : (measured?.dimension ?? null),
      unit: money ? null : (measured?.unit ?? null),
      counted: following.slice(0, 6).map(({ word }) => word),
      spoken,
    });
  };
  for (const match of text.matchAll(FIGURE))
    add(match.index, match.index + match[0].length, false);
  for (const { word, written, at } of wordsOf(text))
    if (SPOKEN.has(word)) add(at, at + written.length, true);
  return found.sort((one, two) => one.at - two.at);
}

/** How often: the adverbs and adjectives of the calendar. */
const RATES: Record<string, string> = {
  hourly: "hour",
  daily: "day",
  diario: "day",
  diaria: "day",
  diariamente: "day",
  weekly: "week",
  semanal: "week",
  semanalmente: "week",
  monthly: "month",
  mensual: "month",
  mensualmente: "month",
  yearly: "year",
  annual: "year",
  annually: "year",
  anual: "year",
  anualmente: "year",
};
const EACH = new Set(["per", "a", "an", "each", "every", "por", "al", "cada"]);

const timeUnit = (word: string): string | null => {
  const known = units().words.get(word);
  return known?.dimension === "TIME" ? known.unit : null;
};

/** The periods a text speaks of as a rate: "per month", "al año", "daily". */
function ratesOf(text: string): Set<string> {
  const words = wordsOf(text).map(({ word }) => word);
  return new Set(
    words.flatMap((word, index) => {
      const rate = RATES[word] ?? RATES[word.replace(/s$|es$/u, "")];
      if (rate) return [rate];
      const unit = timeUnit(word);
      return unit && EACH.has(words[index - 1] ?? "") ? [unit] : [];
    }),
  );
}

/**
 * Whether a text speaks of the period the question asks a rate for: a price
 * per year does not say what a month costs.
 */
export function samePeriod(query: string, scope: string): boolean {
  const asked = ratesOf(query);
  if (!asked.size) return true;
  const said = ratesOf(scope);
  const words = new Set(
    wordsOf(scope).flatMap(({ word }) => timeUnit(word) ?? []),
  );
  return [...asked].every((unit) => said.has(unit) || words.has(unit));
}

export interface AskedQuantity {
  /** What the figure has to measure; null when any kind would do. */
  dimensions: ReadonlySet<Dimension> | null;
  /**
   * The things counted: "students" in "how many students were there"; two
   * words where the question does not say which of them it is.
   */
  counted: readonly string[];
}

const MANY = /\b(?:how many|cuant[oa]s)\b/u;
const MUCH = /\b(?:how much|cuant[oa])\b/u;
const MONEY_ASKED =
  /\b(?:cost|costs|price|prices|fee|worth|pay|paid|charged?|cuesta|cuestan|costo|costos|coste|costes|costaba|costar|precio|precios|importe|monto|tarifa|vale|valen|pagar|paga|pagan|pago|cobra|cobran)\b/u;
const DEGREE: ReadonlyArray<[RegExp, readonly Dimension[]]> = [
  [
    /\bhow old\b|\bcuant[oa]s? tiempo\b|\bque edad\b|\bcuanto (?:dura|tarda|demora)/u,
    ["TIME"],
  ],
  [/\bhow long\b/u, ["TIME", "LENGTH"]],
  [/\bhow (?:far|tall|high|deep|wide)\b|\bcuanto mide/u, ["LENGTH"]],
  [/\bhow heavy\b|\bcuanto pesa/u, ["WEIGHT"]],
  [/\b(?:what|which|que) (?:percent|percentage|porcentaje)\b/u, ["PERCENT"]],
];
const AUXILIARIES = new Set(
  "did do does are were was is have has had can could will would should must may might be been".split(
    " ",
  ),
);

/** What follows the thing counted at once: "how many miles of road". */
const OF_THE_THING = new Set([...AUXILIARIES, "of"]);
/** What follows it, or a verb: "how many bids for it", "guests came to it". */
const NEAR_THE_THING = new Set("for in on at to from with by about".split(" "));

/** What a question asks the figure of; null when it asks for none. */
export function askedQuantity(query: string): AskedQuantity | null {
  const words = wordsOf(query).map(({ word }) => word);
  const folded = words.join(" ");
  for (const [asks, dimensions] of DEGREE)
    if (asks.test(folded))
      return { dimensions: new Set(dimensions), counted: [] };
  const many = MANY.exec(folded);
  if (many) {
    const after = folded
      .slice(many.index + many[0].length)
      .trim()
      .split(" ");
    // English names the thing last, before the verb; Spanish names it first.
    const near = after
      .slice(0, 4)
      .findIndex((word) => OF_THE_THING.has(word) || NEAR_THE_THING.has(word));
    const end = near < 0 ? 2 : near;
    const counted = (
      !many[0].startsWith("how")
        ? after.slice(0, 1)
        : OF_THE_THING.has(after[end] ?? "")
          ? after.slice(Math.max(0, end - 1), end)
          : after.slice(Math.max(0, end - 2), end)
    ).filter(Boolean);
    const measured = counted.flatMap(
      (word) => units().words.get(word) ?? [],
    )[0];
    if (measured)
      return { dimensions: new Set([measured.dimension]), counted: [] };
    if (counted.some((word) => currencies().words.has(word)))
      return { dimensions: new Set(["MONEY"]), counted: [] };
    return { dimensions: null, counted };
  }
  if (MONEY_ASKED.test(folded))
    return { dimensions: new Set(["MONEY"]), counted: [] };
  return MUCH.test(folded) ? { dimensions: null, counted: [] } : null;
}

const YEAR = /^(?:1\d{3}|20\d{2})$/u;

/**
 * Whether a text has a figure of what is asked. `value` is where the figure
 * has to be and `scope` what surrounds it. A figure that measures another
 * thing never answers; one with no unit written may.
 */
export function hasAskedQuantity(
  query: string,
  value: string,
  scope: string = value,
): boolean {
  const around = value === scope ? null : quantitiesOf(scope);
  const found = quantitiesOf(value).map((quantity) => {
    if (quantity.dimension || quantity.counted.length || !around)
      return { quantity, from: value };
    // A bare figure is what it is of where it was taken from.
    const written = value.slice(quantity.at, quantity.end);
    const same = around.find(
      (each) => scope.slice(each.at, each.end) === written,
    );
    return same ? { quantity: same, from: scope } : { quantity, from: value };
  });
  if (!found.length || !samePeriod(query, scope)) return false;
  const asked = askedQuantity(query);
  if (!asked) return found.some(({ quantity }) => !quantity.spoken);
  if (asked.dimensions)
    return found.some(
      ({ quantity, from }) =>
        (quantity.dimension !== null &&
          asked.dimensions!.has(quantity.dimension)) ||
        (quantity.dimension === null &&
          !quantity.spoken &&
          !YEAR.test(from.slice(quantity.at, quantity.end))),
    );
  const { counted } = asked;
  const isCounted = (word: string) =>
    counted.some((thing) => sameRoot(word, thing));
  const counts = found.filter(
    ({ quantity, from }) =>
      quantity.dimension === null &&
      // "2000 guests" are guests; "in 2000" is a year.
      (!YEAR.test(from.slice(quantity.at, quantity.end)) ||
        quantity.counted.slice(0, 2).some(isCounted)),
  );
  if (!counted.length)
    return found.some(
      ({ quantity }) => !quantity.spoken || quantity.dimension !== null,
    );
  const named = wordsOf(scope).filter(({ word }) => isCounted(word));
  if (!named.length) return counts.some(({ quantity }) => !quantity.spoken);
  return counts.some(
    ({ quantity, from }) =>
      // Alone in its cell, it is of what the header says.
      (!quantity.counted.length && !quantity.spoken) ||
      quantity.counted.some(isCounted) ||
      wordsOf(from.slice(Math.max(0, quantity.at - 60), quantity.at))
        .slice(-6)
        .some(({ word }) => isCounted(word)),
  );
}

/** Whether a text says a date, or a year when it is a year that is asked. */
export function hasAskedDate(query: string, value: string): boolean {
  const year = /(?<![\d.,/-])(?:1\d{3}|20\d{2})(?!\d|[.,/]\d)/u.test(value);
  if (/\b(?:year|ano)\b/u.test(foldWord(query))) return year;
  if (year || /\b\d{1,2}[/-]\d{1,2}[/-](?:\d{2}|\d{4})\b/u.test(value))
    return true;
  const words = wordsOf(value).map(({ word }) => word);
  return words.some(
    (word, index) =>
      (months().has(word) &&
        [words[index - 1], words[index - 2], words[index + 1]].some((near) =>
          /^\d{1,2}(?:st|nd|rd|th|o)?$/u.test(near ?? ""),
        )) ||
      /^1\d{2}0s$|^20\d0s$/u.test(word) ||
      (/^(?:century|centuries|siglos?)$/u.test(word) &&
        [words[index - 1], words[index + 1]].some((near) =>
          /^(?:\d{1,2}(?:st|nd|rd|th)?|[ivx]+)$/u.test(near ?? ""),
        )),
  );
}

const plainFigure = (written: string): string => {
  const figure = written.replace(/[^\d.,]/gu, "");
  // 1.249,90 and 1,249.90 are one figure, and 10.000 is 10,000.
  const decimal = /^(.*\d)[.,](\d{1,2}|\d{4,})$/u.exec(figure);
  const whole = (decimal ? decimal[1]! : figure).replace(/[.,]/gu, "");
  return decimal ? `${whole}.${decimal[2]!.replace(/0+$/u, "")}` : whole;
};

/**
 * Whether a text has every figure the question names. An article that speaks
 * of a magnitude of 3.0 says nothing of one of 4.7.
 */
export function hasFiguresOf(query: string, scope: string): boolean {
  const asked = [...query.matchAll(FIGURE)].filter((match) => {
    if (YEAR.test(match[0])) return false;
    // The day of a date is compared with its month and year, elsewhere.
    const beside = [
      ...wordsOf(query.slice(0, match.index)).slice(-2),
      ...wordsOf(query.slice(match.index + match[0].length)).slice(0, 2),
    ];
    return !beside.some(({ word }) => months().has(word));
  });
  if (!asked.length) return true;
  // Of the text any figure will do, also that of "L3" or "2025-03-04".
  const said = new Set(
    [...scope.matchAll(/\d+(?:[.,]\d+)*/gu)].map(([figure]) =>
      plainFigure(figure),
    ),
  );
  return asked.every(([figure]) => said.has(plainFigure(figure)));
}
