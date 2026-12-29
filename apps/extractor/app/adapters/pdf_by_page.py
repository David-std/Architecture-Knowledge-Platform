"""A PDF read page by page: its own text where it has one, OCR where it has not.

The text layer of a digital page is exact and costs nothing, so it is never
given up because another page of the file is a picture. A page whose layer is
missing or broken is read as an image, and so is a scan that somebody else
already read: the better of the two readings stays.
"""

from __future__ import annotations

from ..models import DocumentArtifact
from ..ports import (
    AdapterAvailability,
    CapabilityNotConfigured,
    CapabilityStatus,
    DocumentExtractionRequest,
    DocumentIntelligencePort,
)
from .base import sha256_path
from .deterministic import extract_pdf_text
from .ocr_local import (
    LocalOcrAdapter,
    OcrSettings,
    ocr_page,
    page_items,
    read_pdf_pages,
    reading_metrics,
    reading_warnings,
    unreadable_page_item,
)
from .page_reading import NOT_IN_WORDS, PARTIAL, READ
from .pdf_pages import NO_TEXT_LAYER, SCAN_WITH_TEXT_LAYER, TO_BE_READ, page_plans


class PdfByPageAdapter(DocumentIntelligencePort):
    name = "pdf-by-page"
    version = "1.0"

    def __init__(self, ocr: LocalOcrAdapter) -> None:
        self.ocr = ocr

    def availability(self) -> AdapterAvailability:
        base = self.ocr.availability()
        return base.model_copy(
            update={
                "adapter": self.name,
                "version": self.version,
                "media": ["application/pdf"],
                "complexities": ["mixed"],
            }
        )

    def extract(self, request: DocumentExtractionRequest) -> DocumentArtifact:
        if self.ocr.availability().status != CapabilityStatus.CONFIGURED:
            raise CapabilityNotConfigured("Reading the pages of a PDF needs a local OCR engine")
        settings = OcrSettings.of(request)
        source_hash = sha256_path(request.source_path)
        source_ref = request.source_uri or request.source_id
        plans = {plan.page: plan for plan in page_plans(request.source_path)}
        wanted = [page for page, plan in plans.items() if plan.reason in TO_BE_READ]
        readings = read_pdf_pages(
            request.source_path, wanted, self.ocr.engine(settings), settings, source_hash
        )
        # A layer somebody added to a scan, or one with some letters wrong, is
        # only given up for a reading that is known to be good.
        readings = {
            page: reading
            for page, reading in readings.items()
            if plans[page].reason == NO_TEXT_LAYER
            or reading.status in {READ, PARTIAL}
            or (
                plans[page].reason != SCAN_WITH_TEXT_LAYER
                and reading.status not in NOT_IN_WORDS
            )
        }
        described, vision_warnings, vision_model = self.ocr.describe_pages(
            request, readings, settings, source_hash=source_hash, source_ref=source_ref
        )
        seen = {}
        for page, reading in readings.items():
            items = page_items(reading, source_hash=source_hash, source_ref=source_ref, page=page)
            if page in described:
                items.append(described[page])
            elif reading.status in NOT_IN_WORDS:
                items.append(
                    unreadable_page_item(
                        reading, source_hash=source_hash, source_ref=source_ref, page=page
                    )
                )
            page_artifact = ocr_page(page, reading, source_hash=source_hash, source_ref=source_ref)
            page_artifact.metadata["reason"] = plans[page].reason
            seen[page] = (page_artifact, items)
        artifact = extract_pdf_text(
            request, extractor=self.name, version=self.version, seen=seen
        )
        artifact.configuration = {
            "adapter": self.name,
            "ocr_executed": bool(readings),
            "ocr_engine": self.ocr.engine_name,
            "ocr_engine_version": self.ocr.engine(settings).version,
            "ocr_language": settings.language,
            "ocr_pdf_dpi": settings.dpi,
            "visual_captioning": bool(described),
            **({"vision_model": vision_model} if vision_model else {}),
            **request.configuration,
        }
        artifact.warnings.extend([*vision_warnings, *reading_warnings(readings, len(plans))])
        artifact.quality_metrics.update(
            {**reading_metrics(readings), "generated_descriptions": len(described)}
        )
        return artifact
