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
    for (const id of ids) expect(html).toContain(`<label for="${id}">`);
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

  it("says what is unmeasured and what this deployment cannot run", () => {
    const html = form({});
    expect(html).toContain(
      "Medido: con un modelo potente, subir los pasajes confirmados",
    );
    expect(html).toContain("no tiene reordenador cargado");
    expect(html).toContain("no tiene traductor de preguntas");
  });

  it("labels the entity graph as beta with its needs, cost, result and state", () => {
    const html = form({});
    expect(html).toContain(">Beta</span>");
    expect(html).toContain("Extractor de relaciones");
    expect(html).toContain("la ingesta");
    expect(html).toContain("53,8 %");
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
    expect(form({})).not.toContain("Servidor externo permitido");
    expect(form({}, true)).toContain("Servidor externo permitido");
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
    expect(html).toContain("<td>25 s</td>");
    expect(html).toContain("<td>Solo en local</td>");
    const rows = html.match(/<th scope="row">/g)!.length;
    expect(html.match(/<td>[^<]+<\/td><td>[^<]+<\/td>/g)).toHaveLength(rows);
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
      "Redactor de respuestas: writer-7b (del despliegue)",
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
  const run = (
    units: string[],
    source: "SAVED" | "EDITED",
    warnings: string[] = [],
  ): TestRun => ({
    hits: units.map((unitId, index) => ({
      documentId: `doc-${unitId}`,
      unitId,
      title: unitId,
      path: `notes/${unitId}.md`,
      excerpt: `texto de ${unitId}`,
      trust: "HUMAN_REVIEWED",
      reasons: ["lexical:test"],
      admitted: index === 0,
    })),
    warnings,
    report: {
      source,
      latencyMs: { total: 5400, admission: 1200 },
      models: {
        embedding: { provider: "local", model: "multilingual-e5-small" },
        reranker: null,
        evidenceReader: {
          model: "candidate-reader",
          source: "TEST",
          available: source === "EDITED",
          rankingMode: "OFF",
          readPassages: 4,
        },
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
  it("shows order, movement, admission, models and time for both runs", () => {
    const html = renderToStaticMarkup(
      h(TestComparison, {
        question: "¿plazo?",
        saved: run(["a", "b", "c"], "SAVED"),
        edited: run(["b", "a", "d"], "EDITED", [
          "SETTINGS_TEST_EMBEDDING_NOT_APPLIED",
        ]),
      }),
    );
    expect(html).toContain('aria-label="Configuración guardada"');
    expect(html).toContain("<strong>Sube 1 puesto</strong>");
    expect(html).toContain("<strong>Baja 1 puesto</strong>");
    expect(html).toContain("<strong>Nuevo</strong>");
    expect(html).toContain("<li>notes/c.md</li>");
    expect(html).toContain("<dd>1 de 3 pasajes</dd>");
    expect(html).toContain("5,4 s (confirmar pasajes: 1,2 s)");
    expect(html).toContain("candidate-reader (en prueba), hasta 4 pasajes");
    expect(html).toContain("no se pudo usar aquí");
    expect(html).toContain("no participa en esta prueba");
  });
});
