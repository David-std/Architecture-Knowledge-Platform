import { describe, expect, it, vi } from "vitest";
import type { Postgres } from "@akp/postgres";
import type { LocalSemanticEmbeddingAdapter } from "@akp/retrieval";
import { indexSourceProjectionE5 } from "../src/source-e5-index.js";

const sha = "a".repeat(64);
const unit = (key: string) => ({
  unit_key: key,
  body: "verified original SOURCE body for " + key,
  body_sha256: sha,
  markdown_sha256: sha,
});
const vector = Object.freeze([1, ...Array(383).fill(0)]);

describe("SOURCE E5 materialization gate", () => {
  it("does not call the model when the same fully verified generation is already ready", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [unit("one"), unit("two")] })
      .mockResolvedValueOnce({
        rows: [{ ready: true, expected_units: 2, stored_units: "2" }],
      });
    const embedPassages = vi.fn();
    await expect(
      indexSourceProjectionE5(
        { pool: { query } } as unknown as Postgres,
        "00000000-0000-4000-8000-000000000001",
        { embedPassages } as unknown as LocalSemanticEmbeddingAdapter,
      ),
    ).resolves.toEqual({ units: 2, reused: true });
    expect(embedPassages).not.toHaveBeenCalled();
  });

  it("withholds activation if the complete source/profile has changed", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [unit("one"), unit("two")] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({ rowCount: 0 })
      .mockResolvedValueOnce({ rowCount: 2 })
      .mockResolvedValueOnce({ rowCount: 0 });
    const embedPassages = vi.fn().mockResolvedValue([vector, vector]);
    await expect(
      indexSourceProjectionE5(
        { pool: { query } } as unknown as Postgres,
        "00000000-0000-4000-8000-000000000001",
        { embedPassages } as unknown as LocalSemanticEmbeddingAdapter,
      ),
    ).rejects.toThrow("SOURCE_E5_ACTIVATION_INCOMPLETE_OR_STALE");
    expect(embedPassages).toHaveBeenCalledOnce();
    expect(query.mock.calls.at(-1)?.[0]).toContain("st.expected_units=$4");
  });

  it("rejects mixed markdown SHA before writing any index state", async () => {
    const query = vi.fn().mockResolvedValueOnce({
      rows: [unit("one"), { ...unit("two"), markdown_sha256: "b".repeat(64) }],
    });
    await expect(
      indexSourceProjectionE5(
        { pool: { query } } as unknown as Postgres,
        "00000000-0000-4000-8000-000000000001",
        { embedPassages: vi.fn() } as unknown as LocalSemanticEmbeddingAdapter,
      ),
    ).rejects.toThrow("SOURCE_E5_MIXED_MARKDOWN_REVISIONS");
    expect(query).toHaveBeenCalledOnce();
  });
});
