"""Visual page retrieval (ADR 0008): render PDF pages and embed page images.

A SigLIP-family image-text encoder maps page images and text queries into one
vector space, so a query finds a page by what it shows (a diagram, a chart, a
screenshot), not only by its extracted words. Nothing is enabled unless the
administrator sets ``AKP_VISUAL_PROVIDER=siglip``; the model and its weights
are an explicit, pinned choice (``AKP_VISUAL_MODEL``, ``AKP_VISUAL_MODEL_REVISION``).
"""

from __future__ import annotations

import hashlib
import io
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

from PIL import Image

DEFAULT_MODEL = "google/siglip2-base-patch16-224"
# Hugging Face commit of DEFAULT_MODEL (read through the Hub API on 2026-12-13).
# A branch such as ``main`` can move; a commit cannot, so the default download
# is reproducible and matches the third-party license audit.
DEFAULT_MODEL_REVISION = "75de2d55ec2d0b4efc50b3e9ad70dba96a7b2fa2"
DEFAULT_DPI = 150
_MAX_PAGES = 2000
_MAX_IMAGE_SIDE = 2048
_JPEG_QUALITY = 85


class VisualEncoder(Protocol):
    descriptor: dict[str, Any]

    def embed_images(self, images: list[Image.Image]) -> list[list[float]]: ...

    def embed_texts(self, texts: list[str]) -> list[list[float]]: ...


@dataclass
class VisualPage:
    """One rendered page (or a standalone image) with its embedding."""

    page: int
    width: int
    height: int
    image_jpeg: bytes
    vector: list[float]

    @property
    def image_sha256(self) -> str:
        return hashlib.sha256(self.image_jpeg).hexdigest()


class SiglipEncoder:
    """SigLIP / SigLIP 2 through ``transformers``, loaded on first use."""

    def __init__(
        self,
        model: str = DEFAULT_MODEL,
        revision: str | None = None,
        *,
        local_files_only: bool = False,
        batch_size: int = 8,
    ) -> None:
        self.model_name = model
        self.revision = revision
        self.local_files_only = local_files_only
        self.batch_size = max(1, batch_size)
        self._model: Any = None
        self._processor: Any = None
        self.descriptor: dict[str, Any] = {
            "provider": "siglip",
            "model": model,
            "modelRevision": revision or "unpinned",
            "normalization": "l2",
        }

    def _load(self) -> None:
        if self._model is not None:
            return
        import torch
        from transformers import AutoModel, AutoProcessor

        options: dict[str, Any] = {"local_files_only": self.local_files_only}
        if self.revision:
            options["revision"] = self.revision
        self._processor = AutoProcessor.from_pretrained(self.model_name, **options)
        self._model = AutoModel.from_pretrained(self.model_name, **options).eval()
        torch.set_grad_enabled(False)
        text_config = self._model.config.text_config
        self.descriptor["dimensions"] = int(
            getattr(text_config, "projection_size", None) or text_config.hidden_size
        )

    @staticmethod
    def _normalized(tensor: Any) -> list[list[float]]:
        tensor = tensor / tensor.norm(dim=-1, keepdim=True).clamp(min=1e-12)
        return [[float(value) for value in row] for row in tensor.tolist()]

    def embed_images(self, images: list[Image.Image]) -> list[list[float]]:
        self._load()
        vectors: list[list[float]] = []
        for start in range(0, len(images), self.batch_size):
            batch = [image.convert("RGB") for image in images[start : start + self.batch_size]]
            inputs = self._processor(images=batch, return_tensors="pt")
            features = self._model.get_image_features(**inputs)
            vectors.extend(self._normalized(getattr(features, "pooler_output", features)))
        return vectors

    def embed_texts(self, texts: list[str]) -> list[list[float]]:
        self._load()
        vectors: list[list[float]] = []
        for start in range(0, len(texts), self.batch_size):
            batch = texts[start : start + self.batch_size]
            # SigLIP was trained on lowercase text padded to its full length.
            inputs = self._processor(
                text=[text.lower() for text in batch],
                padding="max_length",
                truncation=True,
                max_length=64,
                return_tensors="pt",
            )
            features = self._model.get_text_features(**inputs)
            vectors.extend(self._normalized(getattr(features, "pooler_output", features)))
        return vectors


def configured_visual_encoder() -> VisualEncoder | None:
    """The administrator's visual encoder, or None when the channel is off."""

    if os.getenv("AKP_VISUAL_PROVIDER", "").strip().lower() != "siglip":
        return None
    model, revision = configured_visual_model()
    return _cached_encoder(
        model,
        revision,
        os.getenv("AKP_LOCAL_FILES_ONLY", "").strip().lower() in {"1", "true"},
    )


def configured_visual_model() -> tuple[str, str | None]:
    """The model ID and revision to load.

    The default model is pinned to ``DEFAULT_MODEL_REVISION`` unless the
    administrator sets ``AKP_VISUAL_MODEL_REVISION``. Another model has no
    default commit, so its revision must be configured to be reproducible.
    """

    model = os.getenv("AKP_VISUAL_MODEL", DEFAULT_MODEL).strip() or DEFAULT_MODEL
    revision = os.getenv("AKP_VISUAL_MODEL_REVISION", "").strip() or None
    if revision is None and model == DEFAULT_MODEL:
        revision = DEFAULT_MODEL_REVISION
    return model, revision


_ENCODERS: dict[tuple[str, str | None, bool], SiglipEncoder] = {}


def _cached_encoder(model: str, revision: str | None, local_only: bool) -> SiglipEncoder:
    key = (model, revision, local_only)
    if key not in _ENCODERS:
        _ENCODERS[key] = SiglipEncoder(model, revision, local_files_only=local_only)
    return _ENCODERS[key]


def _bounded(image: Image.Image) -> Image.Image:
    if max(image.size) <= _MAX_IMAGE_SIDE:
        return image
    image = image.copy()
    image.thumbnail((_MAX_IMAGE_SIDE, _MAX_IMAGE_SIDE))
    return image


def _jpeg(image: Image.Image) -> bytes:
    buffer = io.BytesIO()
    image.convert("RGB").save(buffer, format="JPEG", quality=_JPEG_QUALITY)
    return buffer.getvalue()


def render_pages(path: Path, media_type: str, dpi: int = DEFAULT_DPI) -> list[tuple[int, Image.Image]]:
    """Page images of a PDF, or the image itself for an image source."""

    if media_type == "application/pdf":
        import pypdfium2 as pdfium

        document = pdfium.PdfDocument(str(path))
        try:
            pages: list[tuple[int, Image.Image]] = []
            for index in range(min(len(document), _MAX_PAGES)):
                page = document[index]
                try:
                    bitmap = page.render(scale=dpi / 72)
                    pages.append((index + 1, _bounded(bitmap.to_pil())))
                finally:
                    page.close()
            return pages
        finally:
            document.close()
    if media_type in {"image/png", "image/jpeg", "image/webp"}:
        with Image.open(path) as image:
            return [(1, _bounded(image.copy()))]
    raise ValueError("VISUAL_UNSUPPORTED_MEDIA_TYPE")


def embed_source(
    path: Path, media_type: str, encoder: VisualEncoder, dpi: int = DEFAULT_DPI
) -> list[VisualPage]:
    """Render a source and embed every page image with the encoder."""

    rendered = render_pages(path, media_type, dpi)
    vectors = encoder.embed_images([image for _, image in rendered]) if rendered else []
    return [
        VisualPage(
            page=number,
            width=image.width,
            height=image.height,
            image_jpeg=_jpeg(image),
            vector=vector,
        )
        for (number, image), vector in zip(rendered, vectors, strict=True)
    ]
