"""Shared helpers for canonical artifact adapters."""

from __future__ import annotations

import hashlib
import mimetypes
import os
from collections.abc import Iterable
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from ..models import Artifact, ArtifactItem, DocumentArtifact, StructuralLocator, TableArtifact


def administrator_endpoint(prefix: str) -> tuple[str, str] | None:
    """Model endpoint chosen by the administrator, never by request content.

    Reads ``<prefix>_ENDPOINT`` and ``<prefix>_MODE`` (``local`` or
    ``remote``, default ``remote``). A remote endpoint must use HTTPS and may
    not name a loopback host; credentials embedded in the URL are rejected.
    """

    endpoint = os.getenv(f"{prefix}_ENDPOINT", "").strip()
    if not endpoint:
        return None
    mode = os.getenv(f"{prefix}_MODE", "remote").strip().lower()
    if mode not in {"local", "remote"}:
        return None
    parsed = urlparse(endpoint)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        return None
    if parsed.username or parsed.password:
        return None
    if mode == "remote" and parsed.scheme != "https":
        return None
    if mode == "remote" and parsed.hostname in {"localhost", "127.0.0.1", "::1"}:
        return None
    return endpoint, mode


def sha256_path(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


# The rest come from a list of the system, which a small container does not have.
_MEDIA_TYPES = {
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".epub": "application/epub+zip",
    ".webp": "image/webp",
    ".m4a": "audio/mp4",
}


def infer_media_type(path: Path, declared: str | None = None) -> str:
    if declared and declared != "application/octet-stream":
        return declared
    guessed = _MEDIA_TYPES.get(path.suffix.lower()) or mimetypes.guess_type(path.name)[0]
    if guessed:
        return guessed
    if path.suffix.lower() in {".md", ".markdown"}:
        return "text/markdown"
    if path.suffix.lower() == ".txt":
        return "text/plain"
    return "application/octet-stream"


def locator_dict(locator: StructuralLocator) -> dict[str, Any]:
    return locator.model_dump(exclude_none=True)


def flatten_document_artifact(document: DocumentArtifact) -> list[Artifact]:
    """Create the pre-canonical list consumed by existing API clients."""

    flattened: list[Artifact] = []
    page_kind = {
        "text/markdown": "text",
        "text/plain": "text",
        "text/html": "html-text",
        "application/pdf": "pdf-page-text",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx-slide-text",
    }.get(document.media_type, f"{document.media_type}-page-text")
    for page in document.pages:
        flattened.append(
            Artifact(
                kind=page_kind,
                content=page.text,
                locator=locator_dict(page.locator),
                warnings=document.warnings,
                quality=document.quality,
            )
        )
    semantic_items: Iterable[ArtifactItem | TableArtifact] = (
        *document.blocks,
        *document.tables,
        *document.figures,
    )
    for item in semantic_items:
        content = item.text
        legacy_kind: str = item.kind
        if document.media_type.endswith("wordprocessingml.document"):
            legacy_kind = {
                "paragraph": "docx-paragraph-text",
                "heading": "docx-paragraph-text",
                "table": "docx-table-row-text",
            }.get(item.kind, item.kind)
        elif document.media_type.endswith("presentationml.presentation"):
            legacy_kind = "pptx-slide-text"
        if isinstance(item, TableArtifact):
            rows = [item.headers, *item.rows] if item.headers else item.rows
            content = "\n".join(" | ".join(row) for row in rows) or content
        flattened.append(
            Artifact(
                kind=legacy_kind,
                content=content,
                locator=locator_dict(item.locator),
                warnings=document.warnings,
                quality=document.quality,
            )
        )
    if not flattened:
        flattened.append(
            Artifact(
                kind="document-empty",
                locator={"kind": "document", "path": document.source_id, "source_hash": document.source_hash},
                warnings=[*document.warnings, "NO_STRUCTURED_CONTENT"],
                quality=document.quality,
            )
        )
    return flattened
