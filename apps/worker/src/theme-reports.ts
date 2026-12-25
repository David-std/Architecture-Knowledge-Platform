/**
 * Themes and their reports (beta), as background work after the entity graph
 * is built. Detecting themes uses no model and runs for every vault with an
 * entity graph; reports are written only where the knowledge base turned
 * overview answers on and its space assigned a COMMUNITY_SUMMARY model. A
 * report is keyed by what it was written from, so a run asks the model only
 * about themes that changed and an interrupted one continues where it was.
 */
import {
  ModelResidency,
  isModelResidencyCompatible,
  modelRoleFromStored,
  modelRoleIsPaid,
  modelRoleResidency,
  mostRestrictiveModelResidency,
  type ModelRoleSetting,
} from "@akp/contracts";
import {
  documentModelBoundaries,
  leaseThemeReports,
  listModelRoleAssignments,
  overviewVaults,
  readEntityGraphForThemes,
  readEntityThemes,
  readThemeMaterial,
  readThemeReportStates,
  recordThemeReport,
  releaseThemeReports,
  replaceEntityThemes,
  setThemeContentHash,
  spaceModelResidency,
  vaultsNeedingThemes,
  type Postgres,
} from "@akp/postgres";
import {
  THEME_REPORT_LIMITS,
  THEME_REPORT_PROMPT_VERSION,
  detectEntityThemes,
  themeContentHash,
  themeReportRequest,
  validateThemeReport,
} from "@akp/retrieval";
import { loadVaultKnowledgeProfile } from "./compilation-stage.js";
import {
  createJsonModel,
  ModelCallDeferred,
  type JsonModel,
} from "./model-json.js";

/** The model role a space assigns and a profile may constrain. */
export const THEME_REPORT_MODEL_ROLE = "COMMUNITY_SUMMARY";
/** Themes of one vault that may have a report; broad ones come first. */
export const MAX_THEME_REPORTS_PER_VAULT = 200;
/** A failed report is tried this many times, an hour apart. */
export const MAX_THEME_REPORT_ATTEMPTS = 3;
const MIN_PASSAGES = 2;
const LEASE_SECONDS = 1_800;

/** Detects the themes of vaults whose entity graph changed. */
export async function runThemeDetectionPass(
  db: Postgres,
  options: { batchSize?: number } = {},
): Promise<{ vaults: number; themes: number }> {
  const summary = { vaults: 0, themes: 0 };
  for (const vault of await vaultsNeedingThemes(db, options.batchSize ?? 2)) {
    const graph = await readEntityGraphForThemes(db, vault);
    const themes = detectEntityThemes(graph.entities, graph.facts);
    if (await replaceEntityThemes(db, { ...vault, themes })) {
      summary.vaults += 1;
      summary.themes += themes.length;
    }
  }
  return summary;
}

export interface ThemeReportPassSummary {
  spaces: number;
  written: number;
  reused: number;
  empty: number;
  failed: number;
  withheld: number;
  /** Spaces whose model cannot run or is forbidden by their residency. */
  unavailable: number;
  /** Calls handed to someone who answers later; nothing recorded. */
  deferred: number;
}

export async function runThemeReportPass(
  db: Postgres,
  options: {
    workerId: string;
    /** Model calls in one pass. */
    batchSize?: number;
    createModel?: (setting: ModelRoleSetting) => JsonModel | null;
  },
): Promise<ThemeReportPassSummary> {
  const create = (setting: ModelRoleSetting, spaceId: string) =>
    options.createModel
      ? options.createModel(setting)
      : createJsonModel(setting, {
          db,
          spaceId,
          role: THEME_REPORT_MODEL_ROLE,
        });
  const summary: ThemeReportPassSummary = {
    spaces: 0,
    written: 0,
    reused: 0,
    empty: 0,
    failed: 0,
    withheld: 0,
    unavailable: 0,
    deferred: 0,
  };
  let calls = options.batchSize ?? 3;
  for (const { spaceId, row } of await listModelRoleAssignments(
    db,
    THEME_REPORT_MODEL_ROLE,
  )) {
    if (calls <= 0) break;
    const setting = modelRoleFromStored(row)?.setting;
    if (!setting) continue;
    const vaults = await overviewVaults(db, spaceId);
    if (vaults.length === 0) continue;
    summary.spaces += 1;
    // Space and organization bound every document at once; a model they
    // forbid is not created at all.
    const organization = await db.pool.query<{ model_residency: string }>(
      `select o.model_residency from spaces s
         join organizations o on o.id=s.organization_id where s.id=$1`,
      [spaceId],
    );
    const spaceBound = mostRestrictiveModelResidency(
      (await spaceModelResidency(db, spaceId)) ?? "LOCAL_ONLY",
      ModelResidency.catch("LOCAL_ONLY").parse(
        organization.rows[0]?.model_residency,
      ),
    );
    const residency = modelRoleResidency(setting);
    const model = isModelResidencyCompatible(spaceBound, residency)
      ? create(setting, spaceId)
      : null;
    if (!model) {
      summary.unavailable += 1;
      continue;
    }
    const local = setting.providerKind === "OLLAMA_LOCAL";
    const writer = {
      model: model.identity.model,
      modelDigest: model.identity.modelDigest ?? null,
    };
    for (const vaultId of vaults) {
      if (calls <= 0) break;
      const owner = options.workerId;
      if (
        !(await leaseThemeReports(db, {
          vaultId,
          owner,
          seconds: LEASE_SECONDS,
        }))
      )
        continue;
      try {
        const profile = await loadVaultKnowledgeProfile(db, spaceId, vaultId);
        const profileAllowed = isModelResidencyCompatible(
          profile.profile.modelRoleConstraints.find(
            (constraint) => constraint.role === THEME_REPORT_MODEL_ROLE,
          )?.residency ?? "EXTERNAL_ALLOWED",
          residency,
        );
        const themes = (await readEntityThemes(db, vaultId))
          .sort((left, right) =>
            left.level === right.level ? 0 : left.level === "BROAD" ? -1 : 1,
          )
          .slice(0, MAX_THEME_REPORTS_PER_VAULT);
        for (const theme of themes) {
          if (calls <= 0) break;
          const material = await readThemeMaterial(
            db,
            { ...theme, vaultId },
            THEME_REPORT_LIMITS,
          );
          if (material.passages.length < MIN_PASSAGES) {
            await setThemeContentHash(db, {
              vaultId,
              themeKey: theme.themeKey,
              contentHash: null,
            });
            continue;
          }
          const contentHash = themeContentHash(material, writer);
          await setThemeContentHash(db, {
            vaultId,
            themeKey: theme.themeKey,
            contentHash,
          });
          const state = (
            await readThemeReportStates(db, vaultId, [contentHash])
          ).get(contentHash);
          const retry =
            state?.status === "FAILED" &&
            state.attempts < MAX_THEME_REPORT_ATTEMPTS &&
            state.retryDue;
          // WITHHELD depends on policies that may change, so it is checked
          // again; it costs no model call.
          if (state && state.status !== "WITHHELD" && !retry) {
            summary.reused += 1;
            continue;
          }
          const record = (
            status: "READY" | "EMPTY" | "FAILED" | "WITHHELD",
            extra: {
              title?: string;
              statements?: Parameters<
                typeof recordThemeReport
              >[1]["statements"];
              errorCode?: string;
            } = {},
          ) =>
            recordThemeReport(db, {
              vaultId,
              spaceId,
              contentHash,
              status,
              model: writer.model,
              promptVersion: THEME_REPORT_PROMPT_VERSION,
              title: extra.title ?? null,
              statements: extra.statements ?? [],
              errorCode: extra.errorCode ?? null,
            });
          const boundaries = await documentModelBoundaries(db, [
            ...new Set(material.passages.map((passage) => passage.documentId)),
          ]);
          const allowed =
            profileAllowed &&
            material.passages.every((passage) => {
              const boundary = boundaries.get(passage.documentId);
              return (
                !!boundary &&
                isModelResidencyCompatible(
                  boundary.modelResidency,
                  residency,
                ) &&
                (!modelRoleIsPaid(setting.providerKind) ||
                  boundary.modelCostPolicy !== "NO_PAID")
              );
            });
          if (!allowed) {
            await record("WITHHELD", { errorCode: "SOURCE_POLICY" });
            summary.withheld += 1;
            continue;
          }
          calls -= 1;
          const request = themeReportRequest(material);
          try {
            const report = validateThemeReport(
              await (
                model.about?.({ vaultId, title: "Themes" }) ?? model
              ).complete(request.system, request.user, request.schema),
              material,
            );
            if (report) {
              await record("READY", report);
              summary.written += 1;
            } else {
              await record("EMPTY");
              summary.empty += 1;
            }
          } catch (error) {
            // Not made now: nothing recorded, the next pass asks again.
            if (error instanceof ModelCallDeferred) {
              summary.deferred += 1;
              continue;
            }
            // The provider's message may quote the passages: keep only a code.
            const message = error instanceof Error ? error.message : "";
            await record("FAILED", {
              errorCode: /^[A-Z][A-Z0-9_]{2,80}$/u.test(message)
                ? message
                : "MODEL_CALL_FAILED",
            });
            summary.failed += 1;
          }
        }
      } finally {
        await releaseThemeReports(db, { vaultId, owner });
      }
    }
  }
  return summary;
}
