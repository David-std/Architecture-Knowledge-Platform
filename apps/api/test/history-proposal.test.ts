import type { HistoryEntry } from "@akp/postgres";
import { describe, expect, it } from "vitest";
import { proposedChanges } from "../src/history-proposal.js";

const long =
  "Los cobros fallidos se reintentan con espera exponencial con algo de azar, hasta 6 intentos en total, empezando en 2 segundos y sin que pase de 60 ninguna";
const entry = {
  id: "11111111-2222-4333-8444-555555555555",
  title: "Reintentos",
  content: {
    done: "x",
    results: "100 de 100",
    decisions: [
      { decision: long, why: "Porque sí", decidedBy: "PERSON", leftAside: [] },
      {
        decision: "Avisar después del sexto",
        why: "Va con lo otro",
        decidedBy: "PERSON",
        leftAside: [{ option: "Al tercero", why: "Es pronto" }],
      },
    ],
    references: [],
  },
} as unknown as HistoryEntry;
const rule = {
  id: "99999999-2222-4333-8444-555555555555",
  path: "managed/rules/retries.md",
  externalId: "GEN-1",
  title: "Retries",
  type: "rule",
  layer: "rules",
  frontmatter: {},
};
const propose = (
  decisions: number[],
  evaluation: Parameters<typeof proposedChanges>[0]["evaluation"] = [],
) =>
  proposedChanges({
    entry,
    decisions,
    kind: "decision",
    evaluation,
    approved: [rule],
  });

describe("what a decision of the history is proposed as", () => {
  it("never cuts a figure in its title", () => {
    const [{ title, path }] = propose([0]) as [{ title: string; path: string }];
    expect(title.endsWith("…")).toBe(true);
    expect(title.length).toBeLessThan(145);
    expect(long.startsWith(title.slice(0, -1))).toBe(true);
    expect(long[title.length - 1]).toBe(" ");
    expect(path).toMatch(/^decisions\/11111111-1-los-cobros/u);
  });

  it("says once what several decisions share, in one document", () => {
    const changes = propose(
      [0, 1],
      [{ documentId: rule.id, verdict: "REPLACES", why: "Cambia todo" }],
    );
    expect(changes).toHaveLength(1);
    const { title, content, reason } = changes[0]!;
    expect(reason).toBe(
      "Del historial: Reintentos.\nReemplaza a «Retries»: Cambia todo.",
    );
    expect(content).not.toContain("Cambia todo");
    expect(title).toMatch(
      /^Los cobros fallidos .*…; Avisar después del sexto$/u,
    );
    expect(content.match(/100 de 100/gu)).toHaveLength(1);
    expect(content).toContain(long);
    expect(content).toContain("## Avisar después del sexto");
    expect(content).toContain("- Al tercero: Es pronto");
    expect(content).toContain('supersedes: ["GEN-1"]');
  });
});
