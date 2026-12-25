/**
 * Sections the worker's document-artifact template adds around an extract:
 * provenance identifiers first and a fixed uncertainty note last. They are
 * metadata, not source content, so they are not indexed as knowledge units;
 * the same facts stay available through the document's frontmatter and
 * evidence.
 */
export const DOCUMENT_ARTIFACT_PROVENANCE_HEADING = "Provenance";
export const DOCUMENT_ARTIFACT_UNCERTAINTY_HEADING = "Uncertainty";

/**
 * The template sections of a document, in template order, or undefined when
 * its frontmatter does not mark it as a worker document artifact.
 */
export function documentArtifactGeneratedSections(
  frontmatter: unknown,
): { leading: string[]; trailing: string[] } | undefined {
  const marked =
    frontmatter !== null &&
    typeof frontmatter === "object" &&
    (frontmatter as Record<string, unknown>)
      .document_artifact_schema_version !== undefined &&
    (frontmatter as Record<string, unknown>)
      .document_artifact_schema_version !== null;
  return marked
    ? {
        leading: [DOCUMENT_ARTIFACT_PROVENANCE_HEADING],
        trailing: [DOCUMENT_ARTIFACT_UNCERTAINTY_HEADING],
      }
    : undefined;
}
