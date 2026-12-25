import { createHash } from "node:crypto";
import {
  DocumentArtifact,
  SOURCE_MARKDOWN_RENDERER_VERSION,
  canonicalSourceArtifactJson,
  renderSourceArtifactMarkdown,
} from "@akp/contracts";

/** SOURCE integrity is independent of human-reviewed knowledge state. */
export interface SourceStructuredIntegrityRow {
  source_id: string;
  source_sha256: string;
  source_media_type: string | null;
  artifact_source_hash: string;
  extractor: string;
  extractor_version: string;
  configuration_hash: string | null;
  structured_content_hash: string | null;
  document_artifact: unknown;
}

export interface SourceMarkdownIntegrityRow extends SourceStructuredIntegrityRow {
  source_markdown: string | null;
  source_markdown_hash: string | null;
  source_markdown_renderer_version: string | null;
}

export function sourceStructuredIdentityValid(
  row: SourceStructuredIntegrityRow,
): boolean {
  if (
    row.artifact_source_hash !== row.source_sha256 ||
    !row.configuration_hash ||
    !row.structured_content_hash
  )
    return false;
  const parsed = DocumentArtifact.safeParse(row.document_artifact);
  if (!parsed.success) return false;
  const artifact = parsed.data;
  if (
    artifact.source_id !== row.source_id ||
    artifact.source_hash !== row.source_sha256 ||
    artifact.extractor !== row.extractor ||
    artifact.extractor_version !== row.extractor_version ||
    (row.source_media_type !== null &&
      artifact.media_type.toLowerCase() !== row.source_media_type.toLowerCase())
  )
    return false;
  const structuredHash = createHash("sha256")
    .update(canonicalSourceArtifactJson(artifact), "utf8")
    .digest("hex");
  const configurationHash = createHash("sha256")
    .update(canonicalSourceArtifactJson(artifact.configuration), "utf8")
    .digest("hex");
  return (
    structuredHash === row.structured_content_hash &&
    configurationHash === row.configuration_hash
  );
}

/** Exact-byte projection and renderer must match the persisted artifact. */
export function sourceMarkdownIntegrityValid(
  row: SourceMarkdownIntegrityRow,
): row is SourceMarkdownIntegrityRow & {
  source_markdown: string;
  source_markdown_hash: string;
  source_markdown_renderer_version: string;
} {
  if (
    !sourceStructuredIdentityValid(row) ||
    row.source_markdown === null ||
    row.source_markdown_hash === null ||
    row.source_markdown_renderer_version !== SOURCE_MARKDOWN_RENDERER_VERSION
  )
    return false;
  if (
    createHash("sha256").update(row.source_markdown, "utf8").digest("hex") !==
    row.source_markdown_hash
  )
    return false;
  const parsed = DocumentArtifact.safeParse(row.document_artifact);
  return (
    parsed.success &&
    row.source_markdown === renderSourceArtifactMarkdown(parsed.data)
  );
}
