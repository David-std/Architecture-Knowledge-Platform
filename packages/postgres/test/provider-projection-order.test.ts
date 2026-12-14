import { describe, expect, it } from "vitest";
import { providerProjectionShouldAdvance } from "../src/source-connectors.js";

const at = "2026-12-01T10:00:00.000Z";
const later = "2026-12-01T11:00:00.000Z";
const earlier = "2026-12-01T09:00:00.000Z";

describe("provider projection ordering", () => {
  it("advances only on newer provider versions for ACTIVE projections", () => {
    const current = { sourceVersion: at, lifecycle: "ACTIVE" as const };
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

  it("lets a same-version observation restore a WITHHELD projection", () => {
    const current = { sourceVersion: at, lifecycle: "WITHHELD" as const };
    expect(
      providerProjectionShouldAdvance(
        "PROVIDER_PULL",
        { operation: "UPSERT", sourceVersion: at },
        current,
      ),
    ).toBe(true);
    expect(
      providerProjectionShouldAdvance(
        "PROVIDER_PULL",
        { operation: "UPSERT", sourceVersion: earlier },
        current,
      ),
    ).toBe(false);
  });

  it("never re-applies a same-version deletion to a tombstone", () => {
    expect(
      providerProjectionShouldAdvance(
        "PROVIDER_PULL",
        { operation: "DELETE", sourceVersion: at },
        { sourceVersion: at, lifecycle: "DELETED_TOMBSTONE" },
      ),
    ).toBe(false);
    expect(
      providerProjectionShouldAdvance(
        "PROVIDER_PULL",
        { operation: "UPSERT", sourceVersion: at },
        { sourceVersion: at, lifecycle: "DELETED_TOMBSTONE" },
      ),
    ).toBe(false);
  });

  it("does not order signed-webhook projections by provider version", () => {
    expect(
      providerProjectionShouldAdvance(
        "SIGNED_WEBHOOK",
        { operation: "UPSERT", sourceVersion: "opaque" },
        { sourceVersion: "opaque", lifecycle: "ACTIVE" },
      ),
    ).toBe(true);
  });
});
