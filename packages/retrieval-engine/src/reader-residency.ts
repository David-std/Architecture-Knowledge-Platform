import {
  isModelResidencyCompatible,
  type ModelResidency,
} from "@akp/contracts";
import type {
  EvidenceAdmissionDecision,
  LayeredEvidenceAdmissionEvaluator,
  LayeredEvidenceAdmissionInput,
} from "@akp/retrieval";

/** The model-processing boundary of one document's sources. */
export interface ReaderDocumentBoundary {
  modelResidency: ModelResidency;
  modelCostPolicy: "NO_PAID" | "PAID_ALLOWED";
}

/** Where a Reader processes text and whether it is billed. */
export interface ReaderProcessingBoundary {
  residency: "LOCAL_ONLY" | "EXTERNAL_ALLOWED";
  paid: boolean;
}

export const READER_RESIDENCY_WITHHELD = "STRUCTURAL_READER_RESIDENCY_WITHHELD";
export const READER_UNAVAILABLE = "STRUCTURAL_READER_UNAVAILABLE";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function withheld(reason: string): EvidenceAdmissionDecision {
  return {
    layer: "STRUCTURAL_GUARD",
    verdict: { kind: "INSUFFICIENT" },
    reason,
  };
}

/**
 * Whether a passage may be sent to a Reader: the Reader's residency must be
 * allowed by both the space and every source the document's evidence comes
 * from, and a billed Reader never reads NO_PAID sources. A document whose
 * boundary is unknown is withheld from a non-local Reader.
 */
export function readerMayRead(
  reader: ReaderProcessingBoundary,
  spaceResidency: ModelResidency | null,
  document: ReaderDocumentBoundary | undefined,
): boolean {
  if (reader.residency === "LOCAL_ONLY" && !reader.paid) return true;
  if (
    !isModelResidencyCompatible(
      spaceResidency ?? "LOCAL_ONLY",
      reader.residency,
    )
  )
    return false;
  if (!document) return false;
  if (!isModelResidencyCompatible(document.modelResidency, reader.residency))
    return false;
  return !(reader.paid && document.modelCostPolicy === "NO_PAID");
}

/**
 * Layered admission whose Reader never receives passages its residency does
 * not allow: those candidates get a structural INSUFFICIENT decision and the
 * rest go to the inner pipeline. A boundary lookup failure withholds all.
 */
export class ResidencyBoundedAdmission implements LayeredEvidenceAdmissionEvaluator {
  constructor(
    private readonly inner: LayeredEvidenceAdmissionEvaluator,
    private readonly reader: ReaderProcessingBoundary,
    private readonly spaceResidency: ModelResidency | null,
    private readonly boundaries: (
      documentIds: readonly string[],
    ) => Promise<ReadonlyMap<string, ReaderDocumentBoundary>>,
  ) {}

  async evaluateBatch(
    inputs: readonly LayeredEvidenceAdmissionInput[],
  ): Promise<EvidenceAdmissionDecision[]> {
    if (inputs.length === 0) return [];
    let documents: ReadonlyMap<string, ReaderDocumentBoundary>;
    try {
      documents =
        this.reader.residency === "LOCAL_ONLY" && !this.reader.paid
          ? new Map()
          : await this.boundaries([
              ...new Set(
                inputs
                  .map((input) => input.hit.documentId)
                  .filter((id) => UUID.test(id)),
              ),
            ]);
    } catch {
      return inputs.map(() => withheld(READER_RESIDENCY_WITHHELD));
    }
    const allowed = inputs.map((input) =>
      readerMayRead(
        this.reader,
        this.spaceResidency,
        documents.get(input.hit.documentId),
      ),
    );
    const forwarded = inputs.filter((_, index) => allowed[index]);
    const decisions = forwarded.length
      ? await this.inner.evaluateBatch(forwarded)
      : [];
    // A malformed inner batch must fail the whole admission closed, never
    // shift a verdict onto another passage.
    if (!Array.isArray(decisions) || decisions.length !== forwarded.length)
      throw new Error("READER_RESIDENCY_BATCH_SIZE_MISMATCH");
    let next = 0;
    return inputs.map((_, index) =>
      allowed[index] ? decisions[next++]! : withheld(READER_RESIDENCY_WITHHELD),
    );
  }
}

/** Admission for a space whose chosen Reader cannot run here: fail closed. */
export class UnavailableReaderAdmission implements LayeredEvidenceAdmissionEvaluator {
  async evaluateBatch(
    inputs: readonly LayeredEvidenceAdmissionInput[],
  ): Promise<EvidenceAdmissionDecision[]> {
    return inputs.map(() => withheld(READER_UNAVAILABLE));
  }
}
