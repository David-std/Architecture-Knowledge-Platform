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

const travelBody = (extra = "") => `# Política de viajes

Los viajes de trabajo se reservan a través de la agencia autorizada con al menos diez días hábiles de antelación.

La clase turista es la opción por defecto en todos los vuelos, incluidos los vuelos nocturnos de larga distancia.

El alojamiento se reembolsa hasta el límite diario de la ciudad de destino y la diferencia corre a cargo de la persona.

Las dietas cubren las comidas sin necesidad de tiques y nunca incluyen bebidas alcohólicas.

Las notas de gastos se presentan en los treinta días siguientes al regreso.
${extra}`;

const draft = (extra = "", body = travelBody()) =>
  `---\nid: SRC-NEW\ntitle: "Política de viajes (versión 2)"\nsource_id: ${sourceId}\n${extra}---\n\n${body}`;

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

interface ApprovedRow {
  id: string;
  external_id: string;
  title: string;
  body: string;
}

function fakeDb(approved: ApprovedRow[], pendingContents: string[]): Postgres {
  return {
    pool: {
      query: async (sql: string, parameters: unknown[]) => {
        if (sql.includes("body_cache")) {
          const ids = parameters[0] as string[];
          return {
            rows: approved
              .filter((row) => ids.includes(row.id))
              .map(({ id, body }) => ({ id, body })),
          };
        }
        return sql.includes("from knowledge_documents")
          ? {
              rows: approved.map(({ id, external_id, title }) => ({
                id,
                external_id,
                title,
              })),
            }
          : { rows: pendingContents.map((content) => ({ content })) };
      },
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
            body: travelBody().replace("treinta", "sesenta"),
          },
          {
            id: "doc-v3",
            external_id: "SRC-V3",
            title: "politica-de-viajes-v3.docx",
            body: travelBody(
              "\nEl teletrabajo desde otro país requiere aprobación previa.\n",
            ),
          },
          {
            id: "doc-other",
            external_id: "SRC-OTHER",
            title: "Política de devoluciones v1",
            body: travelBody(),
          },
        ],
        [
          // A pending draft of another older edition, and this source's own draft.
          `---\nid: SRC-V0\ntitle: Política de viajes v0\nsource_id: 00000000-0000-0000-0000-000000000099\n---\n\n${travelBody()}`,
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
    expect(content.endsWith(travelBody())).toBe(true);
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
    const reasons = result.proposedChanges[0]!.reasons;
    expect(reasons).toHaveLength(4);
    expect(reasons[1]).toMatch(/SRC-V1\), \d+% shared text;/u);
    expect(reasons[2]).toMatch(/SRC-V0\), 100% shared text;/u);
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
              body: travelBody(),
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
          [
            {
              id: "d",
              external_id: "X",
              title: "Horario de soporte v1",
              body: travelBody(),
            },
          ],
          [],
        ),
        scope,
        null,
        unchanged,
      ),
    ).toBe(unchanged);
  });

  it("does not relate different events whose titles differ only by year", async () => {
    const election = (year: number, winner: string, detail: string) =>
      `---\nid: ELECTION-${year}\ntitle: ${year} regional council elections\nsource_id: ${year === 2018 ? sourceId : "00000000-0000-0000-0000-000000000098"}\n---\n\n# ${year} regional council elections\n\nThe ${year} regional council elections were held to elect all forty seats of the council. ${winner}\n\n${detail}\n`;
    const draft2018 = election(
      2018,
      "The Green Alliance won a majority for the first time after a campaign focused on public transport.",
      "Turnout rose to sixty-two percent, and two independents entered the council after recounts in the northern districts.",
    );
    const body2014 = election(
      2014,
      "The governing coalition lost six seats but kept control with the support of a regional party.",
      "A dispute over postal ballots delayed the result by a week, and the electoral board later changed its counting rules.",
    );
    const unchanged = plan(draft2018);
    expect(
      await proposeVersionSupersession(
        fakeDb(
          [
            {
              id: "e2014",
              external_id: "ELECTION-2014",
              title: "2014 regional council elections",
              body: body2014,
            },
          ],
          // A pending draft of another year is compared on its own content.
          [election(2022, "A new party won.", "Turnout fell sharply.")],
        ),
        { ...scope, title: "2018 regional council elections" },
        null,
        unchanged,
      ),
    ).toBe(unchanged);
  });

  it("relates annual editions of one document in Spanish and not different seasons", async () => {
    const rules = (year: number, telework: string) =>
      `# Reglamento interno ${year}\n\nEl horario de atención al público es de lunes a viernes, de nueve a dieciocho horas.\n\nLas solicitudes de vacaciones se presentan con un mes de antelación.\n\n${telework}\n\nLas incidencias de seguridad se comunican de inmediato al responsable de seguridad.\n`;
    const draft2024 = `---\nid: REGLAMENTO-2024\ntitle: Reglamento interno 2024\nsource_id: ${sourceId}\n---\n\n${rules(2024, "El teletrabajo se permite hasta tres días por semana.")}`;
    const result = await proposeVersionSupersession(
      fakeDb(
        [
          {
            id: "r2023",
            external_id: "REGLAMENTO-2023",
            title: "Reglamento interno 2023",
            body: rules(
              2023,
              "El teletrabajo se permite hasta dos días por semana.",
            ),
          },
        ],
        [],
      ),
      { ...scope, title: "Reglamento interno 2024" },
      null,
      plan(draft2024),
    );
    expect(result.proposedChanges[0]!.content).toContain(
      'supersedes:\n  - "REGLAMENTO-2023"',
    );

    const season = (year: number, text: string) =>
      `# Temporada ${year} de la liga regional\n\n${text}\n`;
    const draft2021 = `---\nid: LIGA-2021\ntitle: Temporada 2021 de la liga regional\nsource_id: ${sourceId}\n---\n\n${season(2021, "El Atlético Ribera ganó el título en la última jornada tras empatar con el líder. El máximo goleador marcó veintidós goles y el equipo recién ascendido terminó quinto.")}`;
    const unchanged = plan(draft2021);
    expect(
      await proposeVersionSupersession(
        fakeDb(
          [
            {
              id: "l2019",
              external_id: "LIGA-2019",
              title: "Temporada 2019 de la liga regional",
              body: season(
                2019,
                "La temporada se suspendió durante dos meses por las inundaciones y se decidió con una fase final a partido único. Ningún equipo descendió.",
              ),
            },
          ],
          [],
        ),
        { ...scope, title: "Temporada 2021 de la liga regional" },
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
