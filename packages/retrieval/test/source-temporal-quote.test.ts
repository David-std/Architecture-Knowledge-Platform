import { describe, expect, it } from "vitest";
import { boundedTemporalPreambleSourceSpan } from "../src/source-temporal-quote.js";

function trial(
  source: string,
  selectedQuote: string,
  question: string,
  value = "82%",
) {
  const start = source.indexOf(selectedQuote);
  if (start < 0) throw Error("TEST_QUOTE_NOT_IN_SOURCE");
  return boundedTemporalPreambleSourceSpan({
    passage: source,
    query: question,
    span: { startOffset: start, endOffset: start + selectedQuote.length },
    extractedAnswer: value,
  });
}
describe("G122 exact original SOURCE date preamble may be cited only when adjacent", () => {
  const q = "What was H-8 battery level on June 14, 2025?";
  const quote = "unit H-8 measured 82% battery";
  const passage =
    "On 2025-06-14, unit H-8 measured 82% battery; unit H-9 measured 63% battery.";
  it("expands to precisely the source-owned date adjacent to the complete original quote", () => {
    const result = trial(passage, quote, q);
    expect(result).toEqual({
      startOffset: 0,
      endOffset: passage.indexOf(quote) + quote.length,
    });
    expect(passage.slice(result!.startOffset, result!.endOffset)).toBe(
      "On 2025-06-14, unit H-8 measured 82% battery",
    );
  });
  it.each([
    ["wrong ISO day", "On 2025-06-13, unit H-8 measured 82% battery.", q],
    ["wrong year", "On 2024-06-14, unit H-8 measured 82% battery.", q],
    ["source lacks full day", "In 2025, unit H-8 measured 82% battery.", q],
    ["other subject", "On 2025-06-14, unit H-9 measured 82% battery.", q],
    [
      "contradictory two days",
      "On 2025-06-13 and 2025-06-14, unit H-8 measured 82% battery.",
      q,
    ],
    [
      "intervening assertion",
      "On 2025-06-14, the depot cleared checks; unit H-8 measured 82% battery.",
      q,
    ],
    [
      "intervening competing entity",
      "On 2025-06-14, H-9 measured 63% and unit H-8 measured 82% battery.",
      q,
    ],
    [
      "intervening conditional",
      "If approved on 2025-06-14, unit H-8 measured 82% battery.",
      q,
    ],
    ["query has only year", passage, "What was H-8 battery in 2025?"],
    ["future year query", passage, "What was H-8 battery on June 14, 2026?"],
  ])("does not expand unsafe %s", (_label, source, question) => {
    const selected = source.includes(quote)
      ? quote
      : source.includes("unit H-9 measured 82% battery")
        ? "unit H-9 measured 82% battery"
        : quote;
    expect(trial(source, selected, question)).toBeNull();
  });
  it("refuses two source amounts or another identifier in the selected citation", () => {
    const multiple =
      "On 2025-06-14, H-8 battery was 82% and temperature was 18 degrees.";
    expect(
      trial(multiple, "H-8 battery was 82% and temperature was 18 degrees", q),
    ).toBeNull();
    const mixed =
      "On 2025-06-14, H-8 battery was 82% while H-9 battery was 63%.";
    expect(
      trial(mixed, "H-8 battery was 82% while H-9 battery was 63%", q),
    ).toBeNull();
  });
  it.each([
    "On 2025-06-14, H-8 battery check passed and temperature rose to 82 degrees.",
    "On 2025-06-14, H-8 battery and temperature reached 82 degrees.",
  ])(
    "never adds a date to a value of a different metric in the same assertion: %s",
    (source) => {
      const selected = source
        .slice(source.indexOf(", ") + 2)
        .replace(/[.]$/u, "");
      expect(trial(source, selected, q, "82")).toBeNull();
    },
  );
  it.each([
    [
      "source negates the alleged amount",
      "On 2025-06-14, H-8 battery was not 82%.",
      "H-8 battery was not 82%",
    ],
    [
      "source qualifies amount conditionally",
      "On 2025-06-14, H-8 battery was 82% only if calibrated.",
      "H-8 battery was 82% only if calibrated",
    ],
    [
      "source retracts the partial model quote",
      "On 2025-06-14, H-8 battery was 82% but the measurement was void.",
      "H-8 battery was 82%",
    ],
    [
      "quote leaves continuation uncertified",
      "On 2025-06-14, H-8 battery was 82% if approved.",
      "H-8 battery was 82%",
    ],
  ])(
    "never creates a date-qualified affirmative from %s",
    (_label, source, selected) => {
      expect(trial(source, selected, q, "82%")).toBeNull();
    },
  );
  it.each([
    [
      "semicolon retraction",
      "On 2025-06-14, H-8 battery was 82%; however the reading was retracted.",
    ],
    [
      "period retraction",
      "On 2025-06-14, H-8 battery was 82%. However, that value was incorrect.",
    ],
    [
      "Spanish contrast",
      "On 2025-06-14, H-8 battery was 82%; pero no era el valor real.",
    ],
  ])("refuses immediate negating continuation after %s", (_label, source) => {
    expect(trial(source, "H-8 battery was 82%", q, "82%")).toBeNull();
  });
  it("does not broaden a citation that already includes a full date", () => {
    const full = "On June 14, 2025, H-8 battery measured 82%.";
    expect(trial(full, full, q)).toBeNull();
  });
  it("handles Spanish question and source without translating any value", () => {
    const source = "El 14 de junio de 2025, equipo Z-5 marcó 71% de batería.";
    const selected = "equipo Z-5 marcó 71% de batería";
    const result = trial(
      source,
      selected,
      "¿Qué nivel de batería marcó Z-5 el 14 de junio de 2025?",
      "71%",
    );
    expect(result).toEqual({
      startOffset: 0,
      endOffset: source.indexOf(selected) + selected.length,
    });
  });
  it("does not use a calendar marker hidden inside an HTML comment", () => {
    const source = "<!-- On 2025-06-14, --> unit H-8 measured 82% battery.";
    expect(trial(source, quote, q)).toBeNull();
  });
  it("does not mix the adjacent source date with a later claim's date", () => {
    const source =
      "On 2025-06-13, unit H-8 measured 82% battery; on 2025-06-14, unit H-8 measured 90% battery.";
    expect(trial(source, "unit H-8 measured 82% battery", q)).toBeNull();
    const later = trial(source, "unit H-8 measured 90% battery", q, "90%");
    expect(later).not.toBeNull();
    expect(source.slice(later!.startOffset, later!.endOffset)).toBe(
      " on 2025-06-14, unit H-8 measured 90% battery",
    );
  });
});
