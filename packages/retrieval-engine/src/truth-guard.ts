import {
  PostgresTemporalTruthStore,
  type CommunityCandidateRow,
  type DocumentChannelRow,
  type Postgres,
  type TruthSnapshot,
  type TruthSnapshotEntry,
} from "@akp/postgres";
import { telemetry } from "./telemetry.js";
import type {
  RetrievalExecutionOptions,
  RetrievalTruthState,
  TruthConsistencyMode,
} from "./retrieval-options.js";
import type { VectorSearchRow } from "./channel-rows.js";

export function vectorTruthRef(row: VectorSearchRow): string {
  return `vector:${row.generation_id}:${row.unit_id}`;
}
export function communityTruthRef(row: CommunityCandidateRow): string {
  return `community:${row.community_revision}:${row.community_key}`;
}
export function contextFragmentTruthRef(row: DocumentChannelRow): string {
  return `context-fragment:${row.id}:${row.document_revision}`;
}

export type DerivedTruthStoreKind =
  "VECTOR" | "COMMUNITY_REPORT" | "CONTEXT_FRAGMENT";
type DerivedTraceState = "SUPPORTED" | "DISPUTED" | "UNANNOTATED";
export interface DerivedTruthTrace {
  state: DerivedTraceState;
  supportSetId?: string;
}

/**
 * The truth snapshot of one retrieval: captured before any channel runs,
 * applied to every derived candidate (vector, community report, context
 * fragment), and checked again before results leave the engine.
 */
export interface RetrievalTruthGuard {
  readonly consistency: TruthConsistencyMode;
  readonly snapshot: TruthSnapshot;
  readonly revisionByVault: ReadonlyMap<string, TruthSnapshotEntry>;
  /** Drops derived rows the truth store rejects and records the rest's state. */
  filterDerived<T extends { vault_id?: string }>(
    rows: readonly T[],
    input: {
      derivedStoreKind: DerivedTruthStoreKind;
      ref: (row: T) => string;
      warningKind: "VECTOR" | "COMMUNITY" | "CONTEXT_FRAGMENT";
      warningId: (row: T) => string;
      telemetryChannel: "vector" | "community" | "context-pack";
    },
  ): Promise<T[]>;
  /** The recorded truth state of an accepted derived row. */
  trace(
    kind: DerivedTruthStoreKind,
    ref: string,
  ): DerivedTruthTrace | undefined;
  /** Rejects (STRICT) or flags (BEST_EFFORT) a truth change during the query. */
  finalize(): Promise<RetrievalTruthState>;
}

export async function captureRetrievalTruth(
  db: Postgres,
  scope: {
    spaceId: string;
    vaultIds: readonly string[];
    consistency: TruthConsistencyMode;
  },
  options: Pick<RetrievalExecutionOptions, "warningSink" | "truthStateSink">,
): Promise<RetrievalTruthGuard> {
  const { spaceId, vaultIds } = scope;
  const truthConsistency = scope.consistency;
  const truthStore = new PostgresTemporalTruthStore(db);
  const truthSnapshot = await truthStore.captureSnapshot(spaceId, [
    ...vaultIds,
  ]);
  const truthRevisionByVault = new Map(
    truthSnapshot.vaults.map((entry) => [entry.vaultId, entry]),
  );
  const derivedTruthTraceByRef = new Map<string, DerivedTruthTrace>();
  const derivedTruthTraceKey = (
    kind: DerivedTruthStoreKind,
    refValue: string,
  ) => `${kind}:${refValue}`;
  return {
    consistency: truthConsistency,
    snapshot: truthSnapshot,
    revisionByVault: truthRevisionByVault,
    async filterDerived(rows, input) {
      const accepted: (typeof rows)[number][] = [];
      for (const vaultId of vaultIds) {
        const scopedRows = rows.filter((row) => row.vault_id === vaultId);
        if (scopedRows.length === 0) continue;
        const snapshotEntry = truthRevisionByVault.get(vaultId);
        const validations = await truthStore.validateDerivedItems({
          spaceId,
          vaultId,
          derivedStoreKind: input.derivedStoreKind,
          derivedItemRefs: scopedRows.map(input.ref),
          ...(snapshotEntry?.revisionHash
            ? { truthRevisionHash: snapshotEntry.revisionHash }
            : {}),
        });
        const validationByRef = new Map(
          validations.map((validation) => [
            validation.derivedItemRef,
            validation,
          ]),
        );
        for (const row of scopedRows) {
          const validation = validationByRef.get(input.ref(row));
          if (validation?.valid === false) {
            options.warningSink?.push(
              `TRUTH_SUPPORT_REJECTED:${input.warningKind}:${input.warningId(row)}`,
            );
            telemetry.counter("truth_candidate_rejected", 1, {
              channel: input.telemetryChannel,
              state: validation.state,
            });
            continue;
          }
          if (validation?.state === "DISPUTED") {
            options.warningSink?.push(
              `TRUTH_SUPPORT_DISPUTED:${input.warningKind}:${input.warningId(row)}`,
            );
          }
          const state: DerivedTraceState =
            validation?.state === "SUPPORTED" ||
            validation?.state === "DISPUTED" ||
            validation?.state === "UNANNOTATED"
              ? validation.state
              : "UNANNOTATED";
          const supportSetId = validation?.dependency?.supportSetId;
          derivedTruthTraceByRef.set(
            derivedTruthTraceKey(input.derivedStoreKind, input.ref(row)),
            {
              state,
              ...(supportSetId ? { supportSetId } : {}),
            },
          );
          accepted.push(row);
        }
      }
      return accepted;
    },
    trace(kind, ref) {
      return derivedTruthTraceByRef.get(derivedTruthTraceKey(kind, ref));
    },
    async finalize() {
      const changedDuringQuery =
        !(await truthStore.snapshotUnchanged(truthSnapshot));
      const state: RetrievalTruthState = {
        consistency: truthConsistency,
        snapshot: truthSnapshot,
        changedDuringQuery,
      };
      options.truthStateSink?.(state);
      if (changedDuringQuery) {
        if (truthConsistency === "STRICT") {
          throw new Error("CONTEXT_REVISION_CHANGED");
        }
        options.warningSink?.push("CONTEXT_REVISION_CHANGED_BEST_EFFORT");
      }
      return state;
    },
  };
}
