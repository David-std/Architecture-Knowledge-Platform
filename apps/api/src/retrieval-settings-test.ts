/**
 * Settings tests on Search: an administrator runs one question with a
 * knowledge base's stored settings, or with edited ones that are never
 * stored, and sees which models ran and how long it took. This module
 * decides who may run a test and describes the run; Search executes it like
 * any other request, so authorization, scope, residency and the agent floor
 * come from the stored state, never from the test.
 */
import type {
  ModelRoleSetting,
  RetrievalSettingsTest,
  VaultRetrievalSettings,
} from "@akp/contracts";
import {
  readCurrentActiveEmbeddingGenerations,
  spaceModelResidency,
  type Postgres,
} from "@akp/postgres";
import { BOUNDED_CROSS_ENCODER_RERANKER } from "@akp/retrieval";
import { CONTEXT_PASSAGES } from "./routes/answer.js";
import {
  UnavailableReaderAdmission,
  admissionModeOf,
  type RetrievalRuntimeDependencies,
} from "@akp/retrieval-engine";
import {
  hasSpaceAccess,
  unrestrictedSpaceIdsForPermission,
  type Actor,
} from "./auth.js";
import { loadModelRoles, modelRoleRejection } from "./model-roles.js";
import {
  canAccessVaultSettings,
  type DeploymentRetrievalSettings,
  type SpaceReaderSettings,
} from "./routes/retrieval-settings.js";

/** What a settings test needs to know about the deployment. */
export interface SettingsTestDeployment {
  settings: Pick<DeploymentRetrievalSettings, "reader" | "answer"> & {
    spaceReader?: SpaceReaderSettings | null;
  };
  /** Hosted Reader endpoints a space may choose; never sent to clients. */
  readerAllowedEndpoints: readonly string[];
}

/**
 * Why this caller cannot run the test, or null when they can. Testing needs
 * what saving needs: admin on the whole vault for the settings, and on the
 * whole space for a Reader model.
 */
export async function settingsTestRejection(
  db: Postgres,
  input: {
    actor: Actor;
    spaceId: string;
    vaultId: string | undefined;
    test: RetrievalSettingsTest;
    /** Whether this deployment resolves a Reader per request. */
    readerConfigurable: boolean;
    allowedEndpoints: readonly string[];
  },
): Promise<{ status: 400 | 403; code: string } | null> {
  if (!input.vaultId)
    return { status: 400, code: "SETTINGS_TEST_REQUIRES_ONE_VAULT" };
  if (
    !hasSpaceAccess(input.actor, input.spaceId, "admin") ||
    !(await canAccessVaultSettings(
      db,
      input.actor,
      input.spaceId,
      input.vaultId,
      "admin",
    ))
  )
    return { status: 403, code: "SETTINGS_TEST_FORBIDDEN" };
  const role = input.test.evidenceReader;
  if (!role) return null;
  if (
    !unrestrictedSpaceIdsForPermission(input.actor, "admin").includes(
      input.spaceId,
    )
  )
    return { status: 403, code: "SETTINGS_TEST_FORBIDDEN" };
  if (!input.readerConfigurable)
    return { status: 400, code: "EVIDENCE_READER_NOT_DEPLOYED" };
  const rejection = modelRoleRejection("EVIDENCE_READER", role, {
    residency: await spaceModelResidency(db, input.spaceId),
    allowedEndpoints: input.allowedEndpoints,
  });
  return rejection ? { status: 400, code: rejection } : null;
}

/** The test's embedding model differs from the stored one: not applied. */
export const SETTINGS_TEST_EMBEDDING_NOT_APPLIED =
  "SETTINGS_TEST_EMBEDDING_NOT_APPLIED";

/** The report a settings test adds to its Search response. */
export async function settingsTestReport(
  db: Postgres,
  input: {
    spaceId: string;
    vaultId: string;
    test: RetrievalSettingsTest;
    settings: VaultRetrievalSettings;
    dependencies: RetrievalRuntimeDependencies;
    deployment: SettingsTestDeployment["settings"];
    channels: readonly string[];
    rerankCandidates: number | undefined;
    /** The model of a service; absent for the local one. */
    rerankModel: string | undefined;
    transformerUsed: boolean;
    latencyMs: { total: number; admission: number };
  },
) {
  const { settings, dependencies, deployment } = input;
  const [generation] = input.channels.includes("vector")
    ? await readCurrentActiveEmbeddingGenerations(db, {
        spaceId: input.spaceId,
        vaultIds: [input.vaultId],
      })
    : [];
  const mode = admissionModeOf(dependencies);
  const readerSettings = deployment.reader ?? deployment.spaceReader;
  const readerRuns = !!readerSettings && mode !== "DETERMINISTIC";
  const spaceReader: ModelRoleSetting | undefined =
    readerRuns &&
    dependencies.resolveRequestReader &&
    !input.test.evidenceReader
      ? (await loadModelRoles(db, input.spaceId)).EVIDENCE_READER
      : undefined;
  const reader = input.test.evidenceReader ?? spaceReader;
  return {
    source: input.test.settings ? "EDITED" : "SAVED",
    latencyMs: {
      total: Math.round(input.latencyMs.total),
      admission: Math.round(input.latencyMs.admission),
    },
    models: {
      embedding: generation
        ? {
            provider: String(generation.provider),
            model: String(generation.model),
          }
        : null,
      reranker:
        input.rerankCandidates === undefined
          ? null
          : {
              model: input.rerankModel ?? BOUNDED_CROSS_ENCODER_RERANKER,
              candidates: input.rerankCandidates,
            },
      evidenceReader: readerRuns
        ? {
            model: reader?.model ?? deployment.reader?.model ?? "",
            source: input.test.evidenceReader
              ? "TEST"
              : spaceReader
                ? "SPACE"
                : "DEPLOYMENT",
            available: !(
              dependencies.evidenceAdmissionPipeline instanceof
              UnavailableReaderAdmission
            ),
            rankingMode: dependencies.readerRankingMode ?? "OFF",
            readPassages:
              settings.reader?.readPassages ?? readerSettings.readPassages,
          }
        : null,
      queryTransformer:
        input.transformerUsed && dependencies.queryTransformer
          ? { id: dependencies.queryTransformer.id }
          : null,
    },
    answer: {
      contextPassages: settings.answer?.contextPassages ?? CONTEXT_PASSAGES,
      expandedDocuments:
        settings.answer?.expandedDocuments ??
        deployment.answer.expandedDocuments,
      contextChars:
        settings.answer?.contextChars ?? deployment.answer.contextChars,
      focusedRetry: settings.answer?.focusedRetry !== false,
    },
  };
}
