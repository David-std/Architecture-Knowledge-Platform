/**
 * Overview answers (beta): the Answer Writer reads the supporting passages
 * of the theme reports a question touches, instead of only the top-ranked
 * passages. A report only chooses passages: it is never evidence and never
 * cited, and its text reaches the Writer only as the label of a passage.
 *
 * A caller receives a statement of a report, or the passages it names, only
 * when every passage that supports it is readable to that caller now: in a
 * vault and path they may read, active, at or above the trust floor, not a
 * flagged source they excluded, unchanged in the current index, and allowed
 * to reach the Writer by its sources' model residency. A report's title is
 * written from all of its statements, so it is shown only when none was
 * withheld. Nothing here falls back to an ordinary answer: an unavailable
 * overview says why.
 */
import { readableThemeReport, type ThemeStatement } from "@akp/retrieval";
import {
  documentModelBoundaries,
  documentScreenings,
  readOverviewThemeReports,
  readOverviewThemeState,
  readThemeSupportUnits,
  type OverviewThemeReport,
  type Postgres,
  type ThemeSupportUnit,
} from "@akp/postgres";
import {
  TrustTier,
  isModelResidencyCompatible,
  type SearchHit,
  type VaultRetrievalSettings,
} from "@akp/contracts";
import type { AuthorizedRetrievalScope } from "@akp/retrieval-engine";
import { locatePassage, type AnswerContextPassage } from "./routes/answer.js";

export type OverviewUnavailableReason =
  | "OVERVIEW_DISABLED"
  | "OVERVIEW_NEEDS_ONE_KNOWLEDGE_BASE"
  | "OVERVIEW_AS_OF_UNSUPPORTED"
  | "OVERVIEW_THEMES_NOT_BUILT"
  | "OVERVIEW_THEMES_STALE"
  | "OVERVIEW_NO_REPORTS"
  | "OVERVIEW_NOTHING_READABLE";

const UNAVAILABLE_TEXT: Record<
  OverviewUnavailableReason,
  { es: string; en: string }
> = {
  OVERVIEW_DISABLED: {
    es: "Las respuestas de panorama general (beta) están desactivadas en esta base. Puedes hacer una pregunta puntual.",
    en: "Overview answers (beta) are turned off for this knowledge base. You can ask a specific question instead.",
  },
  OVERVIEW_NEEDS_ONE_KNOWLEDGE_BASE: {
    es: "El panorama general se responde sobre una sola base de conocimiento. Elige una o haz una pregunta puntual.",
    en: "An overview answers over one knowledge base. Choose one, or ask a specific question.",
  },
  OVERVIEW_AS_OF_UNSUPPORTED: {
    es: "El panorama general solo describe el conocimiento actual, no una fecha pasada. Para una fecha pasada, haz una pregunta puntual.",
    en: "An overview describes current knowledge only, not a past date. For a past date, ask a specific question.",
  },
  OVERVIEW_THEMES_NOT_BUILT: {
    es: "Los temas de esta base aún no se han detectado: hace falta su grafo de entidades. Mientras tanto, haz una pregunta puntual.",
    en: "This knowledge base's themes have not been detected yet: they need its entity graph. Meanwhile, ask a specific question.",
  },
  OVERVIEW_THEMES_STALE: {
    es: "Los temas de esta base corresponden a una versión anterior de su grafo de entidades y se están actualizando. Mientras tanto, haz una pregunta puntual.",
    en: "This knowledge base's themes describe an older version of its entity graph and are being updated. Meanwhile, ask a specific question.",
  },
  OVERVIEW_NO_REPORTS: {
    es: "Aún no hay informes de temas: el espacio necesita un modelo de redactor de temas y tiempo para escribirlos. Mientras tanto, haz una pregunta puntual.",
    en: "There are no theme reports yet: the space needs a theme report model and time to write them. Meanwhile, ask a specific question.",
  },
  OVERVIEW_NOTHING_READABLE: {
    es: "Ningún tema de esta base se apoya solo en documentos que puedes leer. Haz una pregunta puntual.",
    en: "No theme of this knowledge base rests only on documents you can read. Ask a specific question instead.",
  },
};

export function overviewUnavailableText(
  reason: OverviewUnavailableReason,
  language: "es" | "en",
): string {
  return UNAVAILABLE_TEXT[reason][language];
}

/** Themes an overview answer reads at most, and the Writer's passage limit. */
export const OVERVIEW_MAX_THEMES = 6;
const MAX_PASSAGES = 16;
const LABEL_LIMIT = 500;

export interface OverviewTheme {
  themeKey: string;
  level: "BROAD" | "SUB";
  /** Null when part of the report was withheld from this caller. */
  title: string | null;
  statementsUsed: number;
  statementsWithheld: number;
}

export interface OverviewContext {
  context: AnswerContextPassage[];
  documents: Map<
    string,
    {
      id: string;
      vaultId: string;
      revision: string;
      path: string;
      body: string;
    }
  >;
  governance: Map<
    string,
    { trust: SearchHit["trust"]; lifecycle: SearchHit["lifecycle"] }
  >;
  overview: {
    selection: "MATCHED" | "ALL_BROAD";
    coverage: "ALL" | "PARTIAL";
    themes: OverviewTheme[];
    /** Themes with a report that this answer did not read. */
    themesNotRead: number;
  };
}

const supportKey = (support: { documentId: string; unitKey: string }) =>
  `${support.documentId}\0${support.unitKey}`;

/**
 * Orders reports by how much the question's ranked hits touch their
 * supporting documents. With no report touched, the question is about the
 * knowledge base as a whole and every broad theme is read.
 */
export function selectOverviewReports(
  reports: readonly OverviewThemeReport[],
  ranked: readonly Pick<SearchHit, "documentId">[],
  limit = OVERVIEW_MAX_THEMES,
): { selected: OverviewThemeReport[]; selection: "MATCHED" | "ALL_BROAD" } {
  const rankOf = new Map<string, number>();
  ranked.forEach((hit, index) => {
    if (!rankOf.has(hit.documentId)) rankOf.set(hit.documentId, index + 1);
  });
  const scored = reports
    .map((report, order) => {
      const documents = new Set(
        report.statements.flatMap((statement) =>
          statement.support.map((support) => support.documentId),
        ),
      );
      let score = 0;
      for (const id of documents) {
        const rank = rankOf.get(id);
        if (rank) score += 1 / rank;
      }
      return { report, score, order };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.order - b.order);
  if (scored.length > 0)
    return {
      selected: scored.slice(0, limit).map((entry) => entry.report),
      selection: "MATCHED",
    };
  return {
    selected: reports
      .filter((report) => report.level === "BROAD")
      .slice(0, limit),
    selection: "ALL_BROAD",
  };
}

const trustRank = (tier: string) => TrustTier.options.indexOf(tier as never);

export interface VisibleThemeReport {
  report: OverviewThemeReport;
  /** Null when part of the report was withheld from this caller. */
  title: string | null;
  statements: ThemeStatement[];
  withheld: number;
}

/**
 * The current theme reports of one vault as one caller may see them: only
 * statements whose every supporting passage the caller can read now, and a
 * title only when nothing was withheld. With `writerResidency`, a passage
 * must also be allowed to reach that Writer.
 */
export async function visibleThemeReports(
  db: Postgres,
  input: {
    vaultId: string;
    scope: Pick<AuthorizedRetrievalScope, "vaultIds" | "pathAuthorizer">;
    minimumTrust: TrustTier | undefined;
    flaggedSources: "WARN" | "EXCLUDE";
    writerResidency?: "LOCAL_ONLY" | "EXTERNAL_ALLOWED";
  },
): Promise<
  | { unavailable: OverviewUnavailableReason }
  | { visible: VisibleThemeReport[]; units: Map<string, ThemeSupportUnit> }
> {
  const state = await readOverviewThemeState(db, input.vaultId);
  if (state.status !== "READY")
    return {
      unavailable:
        state.status === "STALE"
          ? "OVERVIEW_THEMES_STALE"
          : "OVERVIEW_THEMES_NOT_BUILT",
    };
  const reports = await readOverviewThemeReports(
    db,
    input.vaultId,
    state.graphRevision,
  );
  if (reports.length === 0) return { unavailable: "OVERVIEW_NO_REPORTS" };

  // Readability of every passage any report names, decided once.
  const supports = [
    ...new Map(
      reports
        .flatMap((report) => report.statements)
        .flatMap((statement) => statement.support)
        .map((support) => [supportKey(support), support]),
    ).values(),
  ];
  const units = await readThemeSupportUnits(db, input.vaultId, supports);
  const documentIds = [
    ...new Set([...units.values()].map((u) => u.documentId)),
  ];
  const [screenings, boundaries] = await Promise.all([
    documentScreenings(db, documentIds),
    documentModelBoundaries(db, documentIds),
  ]);
  const floor = trustRank(input.minimumTrust ?? "UNVERIFIED");
  const allowedVaults = new Set(input.scope.vaultIds);
  const readableUnit = (unit: ThemeSupportUnit | undefined) =>
    !!unit &&
    allowedVaults.has(unit.vaultId) &&
    input.scope.pathAuthorizer(unit.path, unit.vaultId) &&
    unit.lifecycle === "ACTIVE" &&
    !unit.rawResource &&
    trustRank(unit.trustTier) >= floor &&
    !(
      input.flaggedSources === "EXCLUDE" &&
      screenings.get(unit.documentId)?.outcome === "FLAGGED"
    ) &&
    (!input.writerResidency ||
      isModelResidencyCompatible(
        boundaries.get(unit.documentId)?.modelResidency ?? "LOCAL_ONLY",
        input.writerResidency,
      ));
  const readable = (support: ThemeStatement["support"][number]) => {
    const unit = units.get(supportKey(support));
    return readableUnit(unit) && unit!.bodySha256 === support.bodySha256;
  };

  const visible: VisibleThemeReport[] = reports.flatMap((report) => {
    const shown = readableThemeReport(report, readable);
    return shown
      ? [
          {
            report,
            title: shown.title,
            statements: shown.statements,
            withheld: report.statements.length - shown.statements.length,
          },
        ]
      : [];
  });
  if (visible.length === 0) return { unavailable: "OVERVIEW_NOTHING_READABLE" };
  return { visible, units };
}

export async function buildOverviewContext(
  db: Postgres,
  input: {
    vaultId: string | undefined;
    language: "es" | "en";
    asOf: string | undefined;
    settings: VaultRetrievalSettings;
    scope: AuthorizedRetrievalScope;
    ranked: readonly SearchHit[];
    minimumTrust: TrustTier | undefined;
    flaggedSources: "WARN" | "EXCLUDE";
    /** Where the Writer processes text. */
    writerResidency: "LOCAL_ONLY" | "EXTERNAL_ALLOWED";
  },
): Promise<
  { unavailable: OverviewUnavailableReason } | { ready: OverviewContext }
> {
  if (input.settings.overview?.enabled !== true)
    return { unavailable: "OVERVIEW_DISABLED" };
  if (!input.vaultId)
    return { unavailable: "OVERVIEW_NEEDS_ONE_KNOWLEDGE_BASE" };
  if (input.asOf) return { unavailable: "OVERVIEW_AS_OF_UNSUPPORTED" };
  const seen = await visibleThemeReports(db, {
    vaultId: input.vaultId,
    scope: input.scope,
    minimumTrust: input.minimumTrust,
    flaggedSources: input.flaggedSources,
    writerResidency: input.writerResidency,
  });
  if ("unavailable" in seen) return seen;
  const { visible, units } = seen;
  // Selection sees only what the caller may read, so a withheld theme cannot
  // change which themes are read or their order.
  const { selected, selection } = selectOverviewReports(
    visible.map((entry) => ({ ...entry.report, statements: entry.statements })),
    input.ranked,
  );
  const chosen = selected.map((report) =>
    visible.find((entry) => entry.report.themeKey === report.themeKey)!,
  );

  // One passage per statement, statements taken in turn across themes.
  const context: AnswerContextPassage[] = [];
  const documents: OverviewContext["documents"] = new Map();
  const governance: OverviewContext["governance"] = new Map();
  const used = new Map<string, number>();
  const spans = new Set<string>();
  let truncated = false;
  const longest = Math.max(...chosen.map((entry) => entry.statements.length));
  for (let turn = 0; turn < longest; turn += 1) {
    for (const entry of chosen) {
      const statement = entry.statements[turn];
      if (!statement) continue;
      if (context.length >= MAX_PASSAGES) {
        truncated = true;
        break;
      }
      const unit = units.get(supportKey(statement.support[0]!))!;
      // The unit body is the passage; bind it to the document body.
      const documentBody = await documentBodyOf(db, unit, documents);
      const span = locatePassage(documentBody, unit.body);
      if (!span) continue;
      const key = `${unit.documentId}:${span.startUtf16}:${span.endUtf16}`;
      if (spans.has(key)) {
        used.set(
          entry.report.themeKey,
          (used.get(entry.report.themeKey) ?? 0) + 1,
        );
        continue;
      }
      spans.add(key);
      governance.set(unit.documentId, {
        trust: unit.trustTier as SearchHit["trust"],
        lifecycle: unit.lifecycle as SearchHit["lifecycle"],
      });
      const theme = entry.title ?? (input.language === "es" ? "tema" : "theme");
      const label = `${unit.path} (excerpt; ${
        input.language === "es" ? "tema" : "theme"
      } "${theme}": ${statement.text})`
        .replace(/[\u0000-\u001f\u007f]/gu, " ")
        .slice(0, LABEL_LIMIT);
      context.push({
        documentId: unit.documentId,
        vaultId: unit.vaultId,
        revision: unit.documentRevision,
        path: unit.path,
        unitId: unit.unitId,
        startUtf16: span.startUtf16,
        endUtf16: span.endUtf16,
        text: span.text,
        label,
      });
      used.set(
        entry.report.themeKey,
        (used.get(entry.report.themeKey) ?? 0) + 1,
      );
    }
    if (truncated) break;
  }
  const themes: OverviewTheme[] = chosen.map((entry) => ({
    themeKey: entry.report.themeKey,
    level: entry.report.level,
    title: entry.title,
    statementsUsed: used.get(entry.report.themeKey) ?? 0,
    statementsWithheld: entry.withheld,
  }));
  const themesNotRead = visible.length - chosen.length;
  const partial =
    truncated ||
    themes.some(
      (theme) =>
        theme.statementsWithheld > 0 ||
        theme.statementsUsed <
          chosen.find((entry) => entry.report.themeKey === theme.themeKey)!
            .statements.length,
    ) ||
    (selection === "ALL_BROAD" &&
      visible.some(
        (entry) =>
          entry.report.level === "BROAD" &&
          !chosen.some((c) => c.report.themeKey === entry.report.themeKey),
      ));
  return {
    ready: {
      context,
      documents,
      governance,
      overview: {
        selection,
        coverage: partial ? "PARTIAL" : "ALL",
        themes,
        themesNotRead,
      },
    },
  };
}

async function documentBodyOf(
  db: Postgres,
  unit: ThemeSupportUnit,
  documents: OverviewContext["documents"],
): Promise<string> {
  const cached = documents.get(unit.documentId);
  if (cached) return cached.body;
  const result = await db.pool.query<{ body_cache: string }>(
    `select body_cache from knowledge_documents
      where id=$1 and vault_id=$2 and current_revision=$3`,
    [unit.documentId, unit.vaultId, unit.documentRevision],
  );
  const body = result.rows[0]?.body_cache ?? "";
  documents.set(unit.documentId, {
    id: unit.documentId,
    vaultId: unit.vaultId,
    revision: unit.documentRevision,
    path: unit.path,
    body,
  });
  return body;
}

/** Sentence on how much of the knowledge base an overview answer covered. */
export function overviewCoverageText(
  overview: OverviewContext["overview"],
  language: "es" | "en",
): string {
  const read = overview.themes.length;
  const total = read + overview.themesNotRead;
  if (language === "es")
    return overview.coverage === "ALL" && overview.themesNotRead === 0
      ? `Esta respuesta cubre ${read} ${read === 1 ? "tema" : "temas"} de la base.`
      : `Esta respuesta cubre solo parte de la base: ${read} de ${total} temas con informe, y no todas sus frases.`;
  return overview.coverage === "ALL" && overview.themesNotRead === 0
    ? `This answer covers ${read} ${read === 1 ? "theme" : "themes"} of the knowledge base.`
    : `This answer covers only part of the knowledge base: ${read} of ${total} themes with a report, and not all of their statements.`;
}
