import type { Postgres } from "@akp/postgres";
import { loadDictionaries } from "@akp/retrieval";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { warmUpRetrievalModels } from "../src/index-readiness.js";
import { vocabularyOf } from "../src/search-words.js";

const VAULT = "11111111-1111-4111-8111-111111111111";

const database = (words: () => Promise<unknown[]>) => {
  const readWords = vi.fn(words);
  const query = vi.fn(async (sql: string) => ({
    rows: /ts_stat/u.test(sql)
      ? await readWords()
      : /revision from/u.test(sql.replace(/\s+/gu, " "))
        ? [{ vault_id: VAULT, revision: "one" }]
        : /join vaults/u.test(sql)
          ? [{ vault_id: VAULT }]
          : [],
  }));
  return { db: { pool: { query } } as unknown as Postgres, readWords };
};

describe("what is read when the server starts", () => {
  // About a second here, and more on a busy computer.
  beforeAll(async () => {
    await loadDictionaries();
  }, 60_000);

  it("leaves the words of a base ready for the first search", async () => {
    const { db, readWords } = database(async () => [
      { word: "contrato", count: 3 },
    ]);
    const done = await warmUpRetrievalModels(db, { embeddings: false });
    expect(done).toMatchObject({ vocabularies: 1, errors: [] });
    expect((await vocabularyOf(db, [VAULT])).has("contrato")).toBe(true);
    expect(readWords).toHaveBeenCalledTimes(1);
  });

  it("leaves the translator ready for the language of the documents", async () => {
    const { db } = database(async () => [{ word: "contracts", count: 3 }]);
    const transform = vi.fn(() => Promise.reject(new Error("no disk")));
    const done = await warmUpRetrievalModels(db, {
      embeddings: false,
      translator: { id: "one", kind: "MULTI_QUERY", transform },
    });
    expect(transform).toHaveBeenCalledWith(
      expect.objectContaining({ languages: ["en"] }),
    );
    expect(done.errors).toEqual(["translator:no disk"]);
  });

  it("says what failed and does not stop the server", async () => {
    const { db } = database(() => Promise.reject(new Error("busy")));
    const done = await warmUpRetrievalModels(db, { embeddings: false });
    expect(done).toMatchObject({
      vocabularies: 0,
      errors: ["vocabulary:busy"],
    });
  });
});
