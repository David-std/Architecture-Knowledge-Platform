import { describe, expect, it } from "vitest";
import type { CompilationPlan } from "@akp/compiler";
import type { Postgres } from "@akp/postgres";
import {
  proposeVersionSupersession,
  withFrontmatterList,
} from "../src/version-supersession.js";

const sourceId = "00000000-0000-0000-0000-000000000077";
const scope = {
  spaceId: "00000000-0000-0000-0000-000000000001",
  vaultId: "00000000-0000-0000-0000-000000000002",
  sourceId,
  title: "Política de viajes (versión 2)",
};

const draft = (extra = "") =>
  `---\nid: SRC-NEW\ntitle: "Política de viajes (versión 2)"\nsource_id: ${sourceId}\n${extra}---\n\n# Body\n`;

function plan(content: string): CompilationPlan {
  return {
    sourceId,
    corpusRevision: "r1",
    disposition: "NEW",
    summary: "draft",
    proposedChanges: [
      {
        path: "10-sources/new.md",
        operation: "CREATE",
        content,
        reasons: ["machine draft"],
        evidenceIds: [],
      },
    ],
    impactedDocumentIds: [],
    conflicts: [],
    probes: [],
  };
}

function fakeDb(
  approved: { id: string; external_id: string; title: string }[],
  pendingContents: string[],
): Postgres {
  return {
    pool: {
      query: async (sql: string) =>
        sql.includes("from knowledge_documents")
          ? { rows: approved }
          : { rows: pendingContents.map((content) => ({ content })) },
    },
  } as unknown as Postgres;
}

describe("version supersession proposals", () => {
  it("proposes supersedes for older editions and superseded_by for newer ones", async () => {
    const result = await proposeVersionSupersession(
      fakeDb(
        [
          {
            id: "doc-v1",
            external_id: "SRC-V1",
            title: "Política de viajes (versión 1)",
          },
          {
            id: "doc-v3",
            external_id: "SRC-V3",
            title: "politica-de-viajes-v3.docx",
          },
          {
            id: "doc-other",
            external_id: "SRC-OTHER",
            title: "Política de devoluciones v1",
          },
        ],
        [
          // A pending draft of another older edition, and this source's own draft.
          `---\nid: SRC-V0\ntitle: Política de viajes v0\nsource_id: 00000000-0000-0000-0000-000000000099\n---\n`,
          draft(),
        ],
      ),
      scope,
      null,
      plan(draft()),
    );
    const content = result.proposedChanges[0]!.content;
    expect(content).toContain('supersedes:\n  - "SRC-V1"\n  - "SRC-V0"');
    expect(content).toContain('superseded_by:\n  - "SRC-V3"');
    expect(content).not.toContain("SRC-OTHER");
    expect(content.endsWith("---\n\n# Body\n")).toBe(true);
    expect(result.impactedDocumentIds).toEqual(["doc-v1"]);
    expect(result.conflicts).toEqual([
      expect.objectContaining({
        existingDocumentId: "doc-v1",
        proposedStatus: "SUPERSEDED",
      }),
      expect.objectContaining({
        existingDocumentId: "doc-v3",
        proposedStatus: "UNCHANGED",
      }),
    ]);
    expect(result.proposedChanges[0]!.reasons).toHaveLength(4);
  });

  it("leaves a plan unchanged without an edition marker or a matching family", async () => {
    const unchanged = plan(draft());
    expect(
      await proposeVersionSupersession(
        fakeDb(
          [
            {
              id: "d",
              external_id: "X",
              title: "Política de viajes (versión 1)",
            },
          ],
          [],
        ),
        { ...scope, title: "Política de viajes" },
        null,
        unchanged,
      ),
    ).toBe(unchanged);
    expect(
      await proposeVersionSupersession(
        fakeDb(
          [{ id: "d", external_id: "X", title: "Horario de soporte v1" }],
          [],
        ),
        scope,
        null,
        unchanged,
      ),
    ).toBe(unchanged);
  });

  it("keeps a relation the draft already declares", () => {
    const authored = draft('supersedes:\n  - "SRC-CHOSEN"\n');
    expect(withFrontmatterList(authored, "supersedes", ["SRC-V1"])).toBe(
      authored,
    );
  });
});
