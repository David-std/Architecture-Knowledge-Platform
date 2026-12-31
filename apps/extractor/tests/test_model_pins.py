"""Downloaded models are requested at immutable revisions, not moving branches."""

from __future__ import annotations

import re
import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace

import pytest

from app import visual
from app.adapters.optional import (
    DOCLING_LAYOUT_REPOSITORY,
    DOCLING_LAYOUT_REVISION,
    DoclingAdapter,
    pin_docling_layout_model,
)
from app.ports import DocumentExtractionRequest, DocumentIntelligenceError

COMMIT = re.compile(r"^[0-9a-f]{40}$")


def test_default_visual_model_is_pinned_to_a_commit(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("AKP_VISUAL_MODEL", raising=False)
    monkeypatch.delenv("AKP_VISUAL_MODEL_REVISION", raising=False)
    model, revision = visual.configured_visual_model()
    assert model == visual.DEFAULT_MODEL
    assert revision == visual.DEFAULT_MODEL_REVISION
    assert COMMIT.match(visual.DEFAULT_MODEL_REVISION)


def test_visual_revision_override_and_other_models(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AKP_VISUAL_MODEL_REVISION", "a" * 40)
    assert visual.configured_visual_model()[1] == "a" * 40
    # Another model never inherits the default model's commit.
    monkeypatch.setenv("AKP_VISUAL_MODEL", "example/other-siglip")
    monkeypatch.delenv("AKP_VISUAL_MODEL_REVISION")
    assert visual.configured_visual_model() == ("example/other-siglip", None)


class Spec(SimpleNamespace):
    def model_copy(self, *, update: dict[str, object]) -> Spec:
        return Spec(**{**vars(self), **update})


def _pipeline(repo_id: str = DOCLING_LAYOUT_REPOSITORY) -> SimpleNamespace:
    spec = Spec(repo_id=repo_id, revision="main")
    return SimpleNamespace(layout_options=Spec(model_spec=spec))


def test_docling_layout_model_is_pinned_without_mutating_the_default() -> None:
    assert COMMIT.match(DOCLING_LAYOUT_REVISION)
    options = _pipeline()
    default_spec = options.layout_options.model_spec
    pin_docling_layout_model(options)
    assert options.layout_options.model_spec.revision == DOCLING_LAYOUT_REVISION
    assert default_spec.revision == "main"


def test_unaudited_docling_layout_default_fails_closed() -> None:
    with pytest.raises(DocumentIntelligenceError, match="DOCLING_LAYOUT_MODEL_UNPINNED"):
        pin_docling_layout_model(_pipeline("example/other-layout"))
    with pytest.raises(DocumentIntelligenceError, match="DOCLING_LAYOUT_MODEL_UNPINNED"):
        pin_docling_layout_model(SimpleNamespace())


@pytest.mark.parametrize(
    ("media_type", "format_key"), [("application/pdf", "pdf"), ("image/png", "image")]
)
def test_docling_pdf_and_image_pipelines_request_the_pinned_layout(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    media_type: str,
    format_key: str,
) -> None:
    def module(name: str) -> ModuleType:
        result = ModuleType(name)
        result.__path__ = []  # type: ignore[attr-defined]
        monkeypatch.setitem(sys.modules, name, result)
        return result

    class Pipeline:
        def __init__(self) -> None:
            self.layout_options = _pipeline().layout_options
            self.ocr_options = None

    module("docling")
    module("docling.datamodel")
    base_models = module("docling.datamodel.base_models")
    pipeline_options = module("docling.datamodel.pipeline_options")
    converter_module = module("docling.document_converter")
    base_models.InputFormat = SimpleNamespace(PDF="pdf", IMAGE="image")  # type: ignore[attr-defined]
    pipeline_options.PdfPipelineOptions = Pipeline  # type: ignore[attr-defined]
    pipeline_options.TesseractCliOcrOptions = object  # type: ignore[attr-defined]
    converter_module.PdfFormatOption = lambda *, pipeline_options: pipeline_options  # type: ignore[attr-defined]
    converter_module.ImageFormatOption = lambda *, pipeline_options: pipeline_options  # type: ignore[attr-defined]
    converter_module.DocumentConverter = lambda **kwargs: kwargs  # type: ignore[attr-defined]
    source = tmp_path / "source.bin"
    source.write_bytes(b"synthetic-test-only")
    request = DocumentExtractionRequest(
        source_path=source,
        source_id="layout-pin-test",
        media_type=media_type,
        complexity="digital",
        ocr_required=False,
        configuration={},
    )
    converter, _ = DoclingAdapter()._converter(request)
    configured = converter["format_options"][format_key]
    assert configured.layout_options.model_spec.revision == DOCLING_LAYOUT_REVISION


def test_rapidocr_models_follow_the_locked_release() -> None:
    """RapidOCR resolves its model URLs under its own release tag, so the lock pins them."""
    lock = (Path(__file__).resolve().parents[1] / "uv.lock").read_text(encoding="utf-8")
    versions = re.findall(r'name = "rapidocr"\nversion = "([^"]+)"', lock)
    assert versions == ["3.10.1"]
