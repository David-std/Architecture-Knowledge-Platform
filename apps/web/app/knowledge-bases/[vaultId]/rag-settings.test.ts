import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { TestRun } from "../../../lib/rag-settings";
import type {
  EntityGraphState,
  RetrievalCapabilities,
  RetrievalSettings,
} from "../../../lib/settings";
import { DeploymentSettings, roleSummary } from "./rag-settings";
import { RagSettingsForm } from "./rag-settings-form";
import { TestComparison } from "./settings-test-panel";

vi.mock("./actions", () => ({
  saveRetrievalSettings: "/save",
  reindexVault: "/reindex",
}));
vi.mock("../../admin/models/actions", () => ({}));

const capabilities: RetrievalCapabilities = {
  rerankAvailable: false,
  maxRerankCandidates: 32,
  deploymentLexicalRanking: "BM25",
  deploymentRerankCandidates: null,
  deploymentHybrid: {
    fusion: "WEIGHTED_RRF",
    weights: { exact: 3, lexical: 1.5, vector: 1 },
  },
  deployment: {
    vectorSearch: true,
    embedding: {
      provider: "local",
      model: "multilingual-e5-small",
      dimensions: 384,
    },
    queryTransform: null,
    reader: {
      model: "reader-7b",
      rankingMode: "OFF",
      readPassages: 4,
      confirmQuote: true,
      admissionTimeoutMs: 25000,
    },
    admissionMode: "LAYERED",
    answer: { enabled: true, expandedDocuments: 1, contextChars: 16000 },
    visualPages: false,
    entityGraph: false,
    maxUnitsPerDocument: null,
  },
};

const form = (
  settings: RetrievalSettings,
  hostedAllowed = false,
  entityGraph: EntityGraphState | null = null,
) =>
  renderToStaticMarkup(
    h(RagSettingsForm, {
      vaultId: "11111111-1111-1111-1111-111111111111",
      settings,
      capabilities,
      indexedEmbedding: {
        provider: "local",
        model: "multilingual-e5-small",
        dimensions: 384,
      },
      entityGraph,
      hostedAllowed,
      installed: [],
    }),
  );

describe("RagSettingsForm", () => {
  it("labels every control and ties it to its help", () => {
    const html = form({
      embedding: {
        providerKind: "OLLAMA_LOCAL",
        model: "bge-m3:latest",
        modelDigest: "a".repeat(64),
        baseUrl: "http://127.0.0.1:11434",
        dimensions: 1024,
      },
    });
    const ids = [...html.matchAll(/<(?:input|select) id="([^"]+)"/g)].map(
      (match) => match[1],
    );
    expect(ids.length).toBeGreaterThan(25);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids)
      expect(html).toMatch(new RegExp(`<label (class="[^"]+" )?for="${id}">`));
    for (const [, references] of html.matchAll(/aria-describedby="([^"]+)"/g))
      for (const id of references!.split(" "))
        expect(html).toContain(`id="${id}"`);
  });

  it("submits the stored settings intact, including ones no profile sets", () => {
    const settings: RetrievalSettings = {
      hybrid: { documentLengthPrior: 0.4, entityGraph: true },
      reader: { rankingMode: "PROMOTE_CONFIRMED" },
      agents: { minimumTrust: "HUMAN_REVIEWED" },
    };
    const value = /name="settings" value="([^"]+)"/u.exec(form(settings))?.[1];
    expect(JSON.parse(value!.replaceAll("&quot;", '"'))).toEqual(settings);
  });

  it("names the active profile, or Personalizado", () => {
    expect(form({})).toContain("<strong>Equilibrado</strong>");
    expect(form({ hybrid: { weights: { vector: 2 } } })).toContain(
      "<strong>Personalizado</strong>",
    );
  });

  it("says what this deployment cannot run", () => {
    const html = form({});
    expect(html).toContain("no tiene reordenador cargado");
    expect(html).toContain("no tiene traductor de preguntas");
  });

  it("labels the entity graph as beta with its needs, use and state", () => {
    const html = form({});
    expect(html).toContain("Grafo de entidades (beta)");
    expect(html).toContain("Extractor de relaciones");
    expect(html).toContain("la ingesta");
    expect(html).toContain("preguntas que encadenan varios documentos");
    // Figures from one machine or one set of documents stay in the docs.
    expect(html).not.toMatch(/\d+,\d+ (?:%|s)|\d+ de \d+ preguntas/u);
    expect(html).toContain("todavía no tiene un grafo de entidades");
    const built = (current: boolean) =>
      form({}, false, {
        entities: 12,
        facts: 7,
        mentions: 30,
        builtAt: "2026-12-20T00:00:00.000Z",
        current,
      });
    expect(built(true)).toContain("12 entidades, 7 relaciones y 30 menciones");
    expect(built(true)).not.toContain("índice anterior");
    expect(built(false)).toContain("índice anterior");
  });

  it("offers a hosted Reader for the test only where the space allows one", () => {
    expect(form({})).not.toContain("Un servidor externo permitido");
    expect(form({}, true)).toContain("Un servidor externo permitido");
  });

  it("uses words, not server variables", () => {
    expect(form({}, true)).not.toMatch(/AKP_|RRF</u);
  });
});

describe("DeploymentSettings", () => {
  it("shows each fixed value with the reason", () => {
    const html = renderToStaticMarkup(
      h(DeploymentSettings, { capabilities, residency: "LOCAL_ONLY" }),
    );
    expect(html).toContain("Solo lo que confirma el Lector");
    expect(html).toContain(">25 s</td>");
    expect(html).toContain(">Solo en local</td>");
    const rows = html.match(/data-label="Ajuste"/g)!.length;
    expect(rows).toBeGreaterThan(5);
    // On a phone each cell names its column, and no reason is left empty.
    expect(
      html.match(
        /data-label="Valor">[^<]+<\/td><td data-label="Por qué no se cambia aquí">[^<]+<\/td>/g,
      ),
    ).toHaveLength(rows);
  });
});

describe("roleSummary", () => {
  const models = {
    deployment: {
      answerWriter: { id: "w", model: "writer-7b" },
      evidenceReader: { model: "reader-7b" },
    },
  };
  const role = (
    name: string,
    source: "SPACE" | "DEPLOYMENT" | "OFF",
    model?: string,
  ) => ({
    role: name,
    source,
    setting: model ? { providerKind: "ANTHROPIC" as const, model } : null,
    credentialPresent: null,
    residencyAllowed: null,
  });
  it("names the model each task runs with", () => {
    expect(roleSummary(role("ANSWER_WRITER", "DEPLOYMENT"), models)).toBe(
      "Redactor de respuestas: writer-7b (del servidor)",
    );
    expect(
      roleSummary(role("EVIDENCE_READER", "SPACE", "hosted-1"), models),
    ).toBe("Lector de evidencia: hosted-1");
    expect(roleSummary(role("SOURCE_SCREENING", "OFF"), models)).toBe(
      "Revisor de fuentes: desactivado",
    );
  });
});

describe("TestComparison", () => {
  type Reader = TestRun["report"]["models"]["evidenceReader"];
  const reader = (available: boolean): Reader => ({
    model: "candidate-reader",
    source: "TEST",
    available,
    rankingMode: "OFF",
    readPassages: 4,
  });
  const run = (
    units: string[],
    {
      confirmed = 0,
      decider = null,
      trust = "HUMAN_REVIEWED",
      warnings = [],
    }: {
      confirmed?: number;
      decider?: Reader;
      trust?: string;
      warnings?: string[];
    } = {},
  ): TestRun => ({
    hits: units.map((unitId, index) => ({
      documentId: `doc-${unitId}`,
      unitId,
      title: `Documento ${unitId}`,
      path: `notes/${unitId}.md`,
      excerpt: `texto de ${unitId}`,
      trust,
      reasons: ["lexical:test"],
      admitted: index < confirmed,
    })),
    warnings,
    report: {
      source: "SAVED",
      latencyMs: { total: 5400, admission: 1200 },
      models: {
        embedding: { provider: "local", model: "multilingual-e5-small" },
        reranker: null,
        evidenceReader: decider,
        queryTransformer: null,
      },
      answer: {
        contextPassages: 4,
        expandedDocuments: 1,
        contextChars: 16000,
        focusedRetry: true,
      },
    },
  });
  const compare = (saved: TestRun, edited: TestRun) => {
    const html = renderToStaticMarkup(
      h(TestComparison, { question: "¿plazo?", saved, edited }),
    );
    const start = html.indexOf('aria-label="Configuración guardada"');
    const middle = html.indexOf('aria-label="Configuración editada"');
    expect(start).toBeGreaterThan(0);
    expect(middle).toBeGreaterThan(start);
    return {
      html,
      saved: html.slice(start, middle),
      edited: html.slice(middle),
      meaning: html.slice(0, start),
    };
  };
  const times = (html: string, text: string) => html.split(text).length - 1;

  it("keeps a reviewed document apart from an unconfirmed answer", () => {
    const { saved, meaning } = compare(run(["a", "b"]), run(["a", "b"]));
    expect(saved).toContain(
      "<dt>Documentos aprobados</dt><dd>2 de 2 pasajes</dd>",
    );
    expect(saved).toContain(
      "<dt>Respuesta confirmada</dt><dd>0 de 2 pasajes</dd>",
    );
    expect(times(saved, 'class="authority is-approved"')).toBe(2);
    expect(times(saved, "Sin confirmar</span>")).toBe(2);
    expect(saved).toContain("Una regla estricta, sin modelo Lector");
    expect(saved).toContain("deja sin confirmar pasajes que sí responden");
    // The consequence is explained before the lists, not after them.
    expect(meaning).toContain("también llegan al modelo que redacta");
    expect(meaning).toContain("marcados como exploratorios");
  });

  it("marks only the passages that the strict rule confirmed", () => {
    const { saved } = compare(
      run(["a", "b", "c"], { confirmed: 1, trust: "MACHINE_SUPPORTED" }),
      run(["a"]),
    );
    expect(saved).toContain(
      "<dt>Documentos aprobados</dt><dd>0 de 3 pasajes</dd>",
    );
    expect(saved).toContain(
      "<dt>Respuesta confirmada</dt><dd>1 de 3 pasajes</dd>",
    );
    expect(times(saved, "Confirmado</span>")).toBe(1);
    expect(times(saved, "Sin confirmar</span>")).toBe(2);
    expect(times(saved, "Sin revisar</span>")).toBe(3);
  });

  it("names the Reader that decided", () => {
    const { edited } = compare(
      run(["a"]),
      run(["a", "b"], { confirmed: 2, decider: reader(true) }),
    );
    expect(edited).toContain("El modelo Lector candidate-reader (en prueba)");
    expect(edited).toContain("Leyó hasta 4 pasajes");
    expect(times(edited, "Confirmado</span>")).toBe(2);
  });

  it("says that a Reader that could not run confirmed nothing", () => {
    const { saved } = compare(
      run(["a"], { decider: reader(false) }),
      run(["a"]),
    );
    expect(saved).toContain("el Lector candidate-reader no se pudo usar aquí");
    expect(saved).toContain("Por eso no confirmó nada");
    expect(saved).not.toContain("regla estricta");
  });

  it("explains each column by its own decider", () => {
    const { saved, edited } = compare(
      run(["a"]),
      run(["a"], { confirmed: 1, decider: reader(true) }),
    );
    expect(saved).toContain("Una regla estricta");
    expect(saved).not.toContain("candidate-reader");
    expect(edited).toContain("candidate-reader");
    expect(edited).not.toContain("regla estricta");
  });

  it("shows order, movement, models and time for both runs", () => {
    const { html, edited } = compare(
      run(["a", "b", "c"], { confirmed: 1 }),
      run(["b", "a", "d"], {
        confirmed: 1,
        decider: reader(true),
        warnings: ["SETTINGS_TEST_EMBEDDING_NOT_APPLIED"],
      }),
    );
    expect(html).toContain("<strong>Sube 1 puesto</strong>");
    expect(html).toContain("<strong>Baja 1 puesto</strong>");
    expect(html).toContain("<strong>Nuevo</strong>");
    expect(html).toContain("<li>notes/c.md</li>");
    expect(html).toContain("5,4 s (confirmar pasajes: 1,2 s)");
    expect(edited).toContain("candidate-reader (en prueba), hasta 4 pasajes");
    expect(edited).toContain("no participa en esta prueba");
  });
});
