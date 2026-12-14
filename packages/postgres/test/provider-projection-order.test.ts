import { describe, expect, it } from "vitest";
import { providerProjectionShouldAdvance } from "../src/source-connectors.js";

const at = "2026-12-01T10:00:00.000Z";
const later = "2026-12-01T11:00:00.000Z";
const earlier = "2026-12-01T09:00:00.000Z";

describe("provider projection ordering", () => {
  it("advances only on newer provider versions for ACTIVE projections", () => {
    const current = {
      sourceVersion: at,
      sourceSequence: 3,
      lifecycle: "ACTIVE" as const,
    };
    const advance = (operation: string, sourceVersion: string) =>
      providerProjectionShouldAdvance(
        "PROVIDER_PULL",
        { operation, sourceVersion },
        current,
      );
    expect(advance("UPSERT", later)).toBe(true);
    expect(advance("UPSERT", at)).toBe(false);
    expect(advance("UPSERT", earlier)).toBe(false);
    expect(advance("DELETE", at)).toBe(true);
    expect(advance("DELETE", earlier)).toBe(false);
  });

  it("never lets an ordinary stale or equal observation resurrect a tombstone", () => {
    const tombstone = {
      sourceVersion: at,
      sourceSequence: 5,
      lifecycle: "DELETED_TOMBSTONE" as const,
    };
    for (const sourceVersion of [earlier, at]) {
      for (const operation of ["UPSERT", "DELETE"]) {
        expect(
          providerProjectionShouldAdvance(
            "PROVIDER_PULL",
            { operation, sourceVersion },
            tombstone,
          ),
        ).toBe(false);
      }
    }
    expect(
      providerProjectionShouldAdvance(
        "PROVIDER_PULL",
        { operation: "UPSERT", sourceVersion: later },
        tombstone,
      ),
    ).toBe(true);
  });

  it("applies a point-read restore of an older version only to the projection it names", () => {
    for (const lifecycle of ["DELETED_TOMBSTONE", "WITHHELD"] as const) {
      const current = { sourceVersion: at, sourceSequence: 5, lifecycle };
      expect(
        providerProjectionShouldAdvance(
          "PROVIDER_PULL",
          {
            operation: "UPSERT",
            sourceVersion: earlier,
            restoresSourceSequence: 5,
          },
          current,
        ),
      ).toBe(true);
      // A later event changed the projection after the point read: fenced.
      expect(
        providerProjectionShouldAdvance(
          "PROVIDER_PULL",
          {
            operation: "UPSERT",
            sourceVersion: later,
            restoresSourceSequence: 4,
          },
          current,
        ),
      ).toBe(false);
    }
    expect(
      providerProjectionShouldAdvance(
        "PROVIDER_PULL",
        {
          operation: "UPSERT",
          sourceVersion: earlier,
          restoresSourceSequence: 5,
        },
        { sourceVersion: at, sourceSequence: 5, lifecycle: "ACTIVE" },
      ),
    ).toBe(false);
    expect(
      providerProjectionShouldAdvance(
        "PROVIDER_PULL",
        {
          operation: "UPSERT",
          sourceVersion: earlier,
          restoresSourceSequence: 5,
        },
        null,
      ),
    ).toBe(false);
  });

  it("does not order signed-webhook projections by provider version", () => {
    expect(
      providerProjectionShouldAdvance(
        "SIGNED_WEBHOOK",
        { operation: "UPSERT", sourceVersion: "opaque" },
        { sourceVersion: "opaque", sourceSequence: 1, lifecycle: "ACTIVE" },
      ),
    ).toBe(true);
  });
});
