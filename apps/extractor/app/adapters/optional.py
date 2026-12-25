"""Compatibility/runtime surface for optional document-intelligence providers.

Provider-native mappers live in dedicated modules. This module only wires
runtime configuration that belongs to the optional provider boundary; it never
flattens provider output before constructing ``DocumentArtifact``.
"""

from __future__ import annotations

from typing import Any

from ..models import DocumentArtifact
from ..ports import (
    CapabilityNotConfigured,
    DocumentExtractionRequest,
    DocumentIntelligenceError,
)
from .base import infer_media_type
from .docling_native import DoclingAdapter as _NativeDoclingAdapter
from .docling_native import document_from_docling_conversion, map_docling_document

# Docling's default layout model is requested at the moving ``main`` branch.
# AKP pins it to a Hugging Face commit (read through the Hub API on 2026-12-13)
# so that a re-run downloads the same weights the license audit recorded.
# RapidOCR needs no pin here: the locked ``rapidocr`` release resolves its
# models to URLs under its own version tag, each with a SHA-256.
DOCLING_LAYOUT_REPOSITORY = "docling-project/docling-layout-heron"
DOCLING_LAYOUT_REVISION = "8f39ad3c0b4c58e9c2d2c84a38465abf757272d8"


def pin_docling_layout_model(pipeline_options: Any) -> None:
    """Pin the layout model of a Docling PDF/image pipeline to a commit.

    Fails closed when the installed Docling no longer defaults to the audited
    layout repository, instead of downloading an unaudited model.
    """

    layout = getattr(pipeline_options, "layout_options", None)
    spec = getattr(layout, "model_spec", None)
    if (
        layout is None
        or spec is None
        or getattr(spec, "repo_id", None) != DOCLING_LAYOUT_REPOSITORY
        or not hasattr(spec, "revision")
    ):
        raise DocumentIntelligenceError("DOCLING_LAYOUT_MODEL_UNPINNED")
    # Copy rather than mutate: older Docling releases share the default spec.
    pinned = spec.model_copy(update={"revision": DOCLING_LAYOUT_REVISION})
    pipeline_options.layout_options = layout.model_copy(update={"model_spec": pinned})


class DoclingAdapter(_NativeDoclingAdapter):
    """Docling runtime with explicit OCR/table policy and native mapping."""

    def _converter(self, request: DocumentExtractionRequest) -> tuple[Any, bool]:
        try:
            from docling.datamodel.base_models import InputFormat  # type: ignore[import-not-found]
            from docling.datamodel.pipeline_options import (  # type: ignore[import-not-found]
                PdfPipelineOptions,
                TesseractCliOcrOptions,
            )
            from docling.document_converter import (  # type: ignore[import-not-found]
                DocumentConverter,
                ImageFormatOption,
                PdfFormatOption,
            )
        except ImportError as error:
            raise CapabilityNotConfigured("Docling converter API is unavailable") from error

        media_type = infer_media_type(request.source_path, request.media_type)
        ocr_requested = bool(
            request.ocr_required
            or request.complexity == "scanned"
            or media_type.startswith("image/")
        )
        if media_type.startswith("image/"):
            # Images run the same layout model as PDFs; only the pin differs
            # from Docling's default image pipeline.
            image_options = PdfPipelineOptions()
            pin_docling_layout_model(image_options)
            return (
                DocumentConverter(
                    format_options={
                        InputFormat.IMAGE: ImageFormatOption(pipeline_options=image_options)
                    }
                ),
                ocr_requested,
            )
        if media_type != "application/pdf":
            return DocumentConverter(), ocr_requested

        selected_engine = request.configuration.get("ocr_engine") or "provider-default"
        if selected_engine not in ("provider-default", "tesseract_cli"):
            raise DocumentIntelligenceError("DOCLING_OCR_ENGINE_UNSUPPORTED")

        pipeline_options = PdfPipelineOptions()
        pipeline_options.do_ocr = ocr_requested
        if ocr_requested and selected_engine == "tesseract_cli":
            # Explicit, locally installed CLI OCR; never silently switch
            # engines when the caller requested a specific implementation.
            pipeline_options.ocr_options = TesseractCliOcrOptions(
                lang=["eng"],
                scale=2.0,
            )
        pipeline_options.do_table_structure = True
        pin_docling_layout_model(pipeline_options)
        timeout = float(request.configuration.get("timeout_seconds", 300))
        if timeout <= 0 or timeout > 900:
            raise DocumentIntelligenceError("Docling timeout_seconds must be between 1 and 900")
        pipeline_options.document_timeout = timeout

        force_full_page = request.configuration.get("force_full_page_ocr")
        ocr_options = getattr(pipeline_options, "ocr_options", None)
        if (
            force_full_page is not None
            and ocr_options is not None
            and hasattr(ocr_options, "force_full_page_ocr")
        ):
            ocr_options.force_full_page_ocr = bool(force_full_page)

        return (
            DocumentConverter(
                format_options={
                    InputFormat.PDF: PdfFormatOption(
                        pipeline_options=pipeline_options,
                    )
                }
            ),
            ocr_requested,
        )

    def extract(self, request: DocumentExtractionRequest) -> DocumentArtifact:
        if not self._available():
            raise CapabilityNotConfigured("Docling is not installed")
        try:
            converter, ocr_requested = self._converter(request)
            conversion = converter.convert(str(request.source_path))
            document = document_from_docling_conversion(conversion)
            artifact = map_docling_document(document, request)
            artifact.configuration.update(
                {
                    "native_structure": True,
                    "ocr_requested": ocr_requested,
                    "ocr_engine": (
                        request.configuration.get("ocr_engine") or "provider-default"
                    )
                    if ocr_requested
                    else None,
                }
            )
            return artifact
        except (CapabilityNotConfigured, DocumentIntelligenceError):
            raise
        except Exception as error:  # pragma: no cover - provider-specific API
            raise DocumentIntelligenceError("DOCLING_EXTRACTION_FAILED") from error


__all__ = [
    "DOCLING_LAYOUT_REPOSITORY",
    "DOCLING_LAYOUT_REVISION",
    "DoclingAdapter",
    "pin_docling_layout_model",
]
