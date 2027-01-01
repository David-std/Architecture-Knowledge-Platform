import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { TestRun } from "../../../lib/rag-settings";
import type {
  EntityGraphState,
  RetrievalCapabilities,
  RetrievalSettings,
} from "../../../lib/settings";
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
  {
    translates = true,
    words = false,
    ...more
  }: Partial<Parameters<typeof RagSettingsForm>[0]> & { words?: boolean } = {},
) =>
  renderToStaticMarkup(
    h(RagSettingsForm, {
      opensAt: "ajustes-partida",
      vaultId: "11111111-1111-1111-1111-111111111111",
      settings,
      capabilities,
      indexedEmbedding: words
        ? null
        : {
            provider: "local",
            model: "multilingual-e5-small",
            dimensions: 384,
          },
      entityGraph,
      hostedAllowed,
      installed: [],
      services,
      translates,
      ...more,
    }),
  );

const VOYAGE = "https://api.voyageai.com/v1";
const services = {
  embedding: [
    { name: "Voyage", baseUrl: VOYAGE, models: ["voyage-4-large"] },
    { name: "Mistral", baseUrl: "https://m.test/v1", models: ["m-embed"] },
  ],
  rerank: [
    { name: "Cohere", baseUrl: "https://c.test/v2", models: ["rerank-5"] },
    { name: "Voyage", baseUrl: VOYAGE, models: ["rerank-3"] },
  ],
};

describe("RagSettingsForm", () => {
  it("says which settings change nothing for now", () => {
    const missing = form({}, false, null, { translates: false, words: true });
    expect(missing).toContain("Ahora solo lo hace quien pregunta desde");
    expect(missing).toContain("no hay peso del significado que repartir");
    const everything = form({});
    expect(everything).not.toContain("Ahora solo lo hace quien pregunta");
    expect(everything).not.toContain("no hay peso del significado");
  });

  it("offers BGE-M3 where it is installed and not in use", () => {
    const offered = "ya tiene BGE-M3";
    const local = (model: string) => ({
      installed: [{ model, modelDigest: "a".repeat(64) }],
    });
    expect(form({}, false, null, local("bge-m3:latest"))).toContain(offered);
    expect(form({}, false, null, local("BAAI/bge-m3"))).toContain(offered);
    expect(form({}, false, null, local("bge-m3000"))).not.toContain(offered);
    expect(form({})).not.toContain(offered);
    expect(
      form({}, false, null, {
        ...local("bge-m3:latest"),
        indexedEmbedding: {
          provider: "ollama",
          model: "bge-m3:latest",
          dimensions: 1024,
        },
      }),
    ).not.toContain(offered);
  });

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

  it("offers nothing this server cannot do", () => {
    const html = form({});
    expect(html).not.toContain("Máxima precisión");
    expect(html).not.toContain(">Orden de los resultados</button>");
    expect(html).toContain("Pasajes que lee por pregunta");
    expect(html).not.toMatch(/servidor no (?:tiene|usa)|Valor del servidor/u);
  });

  it("labels the entity graph as beta with its needs, use and state", () => {
    const html = form({});
    expect(html).toContain("Grafo de entidades");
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

  it("offers hosted services only where the space lets the texts leave", () => {
    expect(form({})).not.toMatch(/clave de API/u);
    const html = form({}, true);
    expect(html).toContain("Modelo externo, con clave de API");
    expect(html).toContain("Con un modelo externo y clave de API");
    // Their fields come when one is chosen.
    expect(html).not.toContain('type="password"');
  });

  it("asks once for the key of a service that does both parts", () => {
    const both = (rerank: string): RetrievalSettings => ({
      embedding: {
        providerKind: "OPENAI_COMPATIBLE",
        baseUrl: VOYAGE,
        model: "voyage-4-large",
        dimensions: 1024,
      },
      rerank: {
        enabled: true,
        candidates: 30,
        service: { baseUrl: rerank, model: "rerank-3" },
      },
    });
    const keys = (html: string) =>
      [...html.matchAll(/<input [^>]*type="password"[^>]*>/gu)].map(String);
    expect(keys(form(both(VOYAGE), true))).toHaveLength(1);
    const two = keys(
      form(both("https://c.test/v2"), true, null, {
        serviceKeys: [{ baseUrl: VOYAGE, savedAt: "2026-12-30T00:00:00Z" }],
      }),
    );
    expect(two).toHaveLength(2);
    expect(two[0]).toContain("Ya hay una guardada");
    expect(two[0]).not.toContain("required");
    expect(two[1]).toContain("required");
    // What is sent to the server and the test has the choice, not a key.
    const sent = /name="settings" value="([^"]+)"/u.exec(
      form(both(VOYAGE), true),
    )?.[1];
    expect(JSON.parse(sent!.replaceAll("&quot;", '"'))).toEqual(both(VOYAGE));
  });

  it("says how many passages are not sent", () => {
    expect(form({}, true, null, { keptHere: 12 })).toContain(
      "12 pasajes no salen de aquí",
    );
    expect(form({}, true)).not.toContain("no salen de aquí");
  });

  it("offers a hosted Reader for the test only where the space allows one", () => {
    expect(form({})).not.toContain("Un servidor externo permitido");
    expect(form({}, true)).toContain("Un servidor externo permitido");
  });

  it("uses words, not server variables", () => {
    expect(form({}, true)).not.toMatch(/AKP_|RRF</u);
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
