import { expect, it } from "vitest";
import { isDatabaseOutage, outageWaitMs } from "../src/database-outage.js";

const coded = (code: string) => Object.assign(new Error("x"), { code });

it("tells a database that is away from work that is wrong", () => {
  expect(isDatabaseOutage(coded("ECONNREFUSED"))).toBe(true);
  expect(isDatabaseOutage(coded("57P01"))).toBe(true);
  expect(
    isDatabaseOutage(new Error("Connection terminated unexpectedly")),
  ).toBe(true);
  expect(isDatabaseOutage(new AggregateError([coded("ECONNREFUSED")]))).toBe(
    true,
  );
  expect(
    isDatabaseOutage(new Error("failed", { cause: coded("ECONNRESET") })),
  ).toBe(true);
  expect(isDatabaseOutage(coded("23505"))).toBe(false);
  expect(isDatabaseOutage(new Error("CONTEXT_REVISION_CHANGED"))).toBe(false);
  expect(isDatabaseOutage("ECONNREFUSED")).toBe(false);
});

it("waits longer each time, half a minute at most", () => {
  expect([1, 2, 3, 6, 40].map(outageWaitMs)).toEqual([
    1000, 2000, 4000, 30_000, 30_000,
  ]);
});
