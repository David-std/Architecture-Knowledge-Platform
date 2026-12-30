"""Visual page retrieval (ADR 0008): embed what a page shows.

A page of words is found by its words. What is embedded is the pages with
something drawn on them, each drawing on its own, and the pages that
could not be read or were read with doubts.

A SigLIP-family image-text encoder maps page images and text queries into one
vector space, so a query finds a page by what it shows (a diagram, a chart, a
screenshot), not only by its extracted words. Nothing is enabled unless the
administrator sets ``AKP_VISUAL_PROVIDER=siglip``; the model and its weights
are an explicit, pinned choice (``AKP_VISUAL_MODEL``, ``AKP_VISUAL_MODEL_REVISION``).
"""

from __future__ import annotations

import hashlib
import io
import logging
import math
import os
import random
from collections.abc import Collection, Iterator
from dataclasses import dataclass
from pathlib import Path
from threading import Lock
from typing import Any, Protocol
from weakref import WeakKeyDictionary

from PIL import Image, ImageDraw, ImageFont, ImageOps

from .drawn_regions import drawn_regions

DEFAULT_MODEL = "google/siglip2-base-patch16-224"
# Hugging Face commit of DEFAULT_MODEL (read through the Hub API on 2026-12-13).
# A branch such as ``main`` can move; a commit cannot, so the default download
# is reproducible and matches the third-party license audit.
DEFAULT_MODEL_REVISION = "75de2d55ec2d0b4efc50b3e9ad70dba96a7b2fa2"
DEFAULT_DPI = 150
_MAX_PAGES = 2000
_MAX_IMAGE_SIDE = 2048
_JPEG_QUALITY = 85
_AT_ONCE = 32
VISUAL_MEDIA_TYPES = frozenset({"application/pdf", "image/png", "image/jpeg", "image/webp"})


class VisualEncoder(Protocol):
    descriptor: dict[str, Any]

    def embed_images(self, images: list[Image.Image]) -> list[list[float]]: ...

    def embed_texts(self, texts: list[str]) -> list[list[float]]: ...


@dataclass
class VisualPage:
    """A page, or one of its drawings, with its embedding."""

    page: int
    width: int
    height: int
    image_jpeg: bytes
    vector: list[float]
    #: 0 for the whole page, then its drawings from the largest, from 1.
    region_index: int = 0
    #: Where the drawing is, in parts of the page: left, top, width, height.
    region: tuple[float, float, float, float] | None = None

    @property
    def image_sha256(self) -> str:
        return hashlib.sha256(self.image_jpeg).hexdigest()


def model_threads() -> int:
    """Processors the image model takes at a time (``AKP_MODEL_THREADS``).

    Left to itself it takes all of them, which makes a personal computer
    unusable while a book is read and gains little.
    """

    configured = os.getenv("AKP_MODEL_THREADS", "").strip()
    if configured.isdigit() and int(configured) > 0:
        return min(int(configured), 256)
    return max(1, min(4, (os.cpu_count() or 1) // 2))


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
        self._loading = Lock()
        self.descriptor: dict[str, Any] = {
            "provider": "siglip",
            "model": model,
            "modelRevision": revision or "unpinned",
            "normalization": "l2",
        }

    @property
    def ready(self) -> bool:
        return self._model is not None

    def _load(self) -> None:
        with self._loading:
            if self._model is None:
                self._load_model()

    def _load_model(self) -> None:
        import torch
        from transformers import AutoModel, AutoProcessor

        torch.set_num_threads(model_threads())
        options: dict[str, Any] = {"local_files_only": self.local_files_only}
        if self.revision:
            options["revision"] = self.revision
        self._processor = AutoProcessor.from_pretrained(self.model_name, **options)
        model = AutoModel.from_pretrained(self.model_name, **options).eval()
        torch.set_grad_enabled(False)
        text_config = model.config.text_config
        self.descriptor["dimensions"] = int(
            getattr(text_config, "projection_size", None) or text_config.hidden_size
        )
        self._model = model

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


def load_in_background() -> None:
    """Fetches the model when the service starts and not when somebody waits.

    The first time it is a long download; a failure is told by the first use.
    """

    try:
        encoder = configured_visual_encoder()
        if isinstance(encoder, SiglipEncoder):
            encoder._load()
    except Exception:
        logging.getLogger(__name__).exception("The visual model could not be loaded")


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


def _pages(
    path: Path, media_type: str, dpi: int, first: int, last: int
) -> Iterator[tuple[int, Image.Image]]:
    """The images of the pages, one at a time: a book does not fit in memory."""

    if media_type == "application/pdf":
        import pypdfium2 as pdfium

        document = pdfium.PdfDocument(str(path))
        try:
            for number in range(first, min(len(document), last) + 1):
                page = document[number - 1]
                try:
                    yield number, _bounded(page.render(scale=dpi / 72).to_pil())
                finally:
                    page.close()
        finally:
            document.close()
    elif first <= 1 <= last:
        with Image.open(path) as image:
            yield 1, _bounded(ImageOps.exif_transpose(image) or image.copy())


def page_count(path: Path, media_type: str) -> int:
    if media_type not in VISUAL_MEDIA_TYPES:
        raise ValueError("VISUAL_UNSUPPORTED_MEDIA_TYPE")
    if media_type != "application/pdf":
        return 1
    import pypdfium2 as pdfium

    document = pdfium.PdfDocument(str(path))
    try:
        return len(document)
    finally:
        document.close()


def embed_source(
    path: Path,
    media_type: str,
    encoder: VisualEncoder,
    *,
    asked: Collection[int] = (),
    first: int = 1,
    last: int = _MAX_PAGES,
    dpi: int = DEFAULT_DPI,
) -> list[VisualPage]:
    """Embed the pages with something to see between two, and those ``asked``."""

    if media_type not in VISUAL_MEDIA_TYPES:
        raise ValueError("VISUAL_UNSUPPORTED_MEDIA_TYPE")
    found: list[VisualPage] = []
    waiting: list[Image.Image] = []

    def embed() -> None:
        vectors = encoder.embed_images(waiting)
        for entry, vector in zip(found[-len(waiting) :], vectors, strict=True):
            entry.vector = vector
        waiting.clear()

    for number, image in _pages(path, media_type, dpi, first, min(last, _MAX_PAGES)):
        whole = (0, 0, image.width, image.height)
        drawn = drawn_regions(image)
        if not drawn and number not in asked and media_type == "application/pdf":
            continue
        for index, box in enumerate([whole, *drawn]):
            # The words around a drawing only blur what it looks like.
            if index == 0 and drawn and number not in asked and media_type == "application/pdf":
                continue
            shown = image if index == 0 else image.crop(box)
            left, top, right, bottom = box
            found.append(
                VisualPage(
                    page=number,
                    width=shown.width,
                    height=shown.height,
                    image_jpeg=_jpeg(shown),
                    vector=[],
                    region_index=index,
                    region=None
                    if index == 0
                    else (
                        round(left / image.width, 4),
                        round(top / image.height, 4),
                        round((right - left) / image.width, 4),
                        round((bottom - top) / image.height, 4),
                    ),
                )
            )
            waiting.append(shown)
        if len(waiting) >= _AT_ONCE:
            embed()
    if waiting:
        embed()
    return found


def plain_page(seed: int, size: int) -> Image.Image:
    """A page of words that say nothing, against which a likeness is measured.

    Every page looks a little like every question. How much more a drawing
    looks like it than a plain page does is what tells a match from chance.
    """

    drawn = random.Random(seed)
    page = Image.new("RGB", (1240, 1754), "white")
    draw = ImageDraw.Draw(page)
    font = ImageFont.load_default(size)
    top = 110
    while top < 1640:
        text, width = "", 1020 if drawn.random() > 0.15 else 400
        while draw.textlength(text, font=font) < width:
            text += drawn.choice(_WORDS) + " "
        draw.text((110, top), text, fill=20, font=font)
        top += int(size * 1.45)
    return page


_WORDS = ["lorem", "ipsum", "dolor", "sit", "amet", "consectetur", "adipiscing", "elit", "sed", "do", "eiusmod", "tempor", "incididunt", "ut", "labore", "et", "dolore", "magna", "aliqua", "enim", "ad", "minim", "veniam", "quis", "nostrud"]
_PLAIN: WeakKeyDictionary[VisualEncoder, list[list[float]]] = WeakKeyDictionary()


def embed_queries(encoder: VisualEncoder, queries: list[str]) -> list[list[float]]:
    """Queries as the encoder understands them best: as they are, and as the
    caption of a photo, which is what it learnt from. The two are averaged."""

    both = encoder.embed_texts(
        [text for query in queries for text in (query, f"this is a photo of {query}.")]
    )
    vectors = []
    for plain, caption in zip(both[::2], both[1::2], strict=True):
        middle = [a + b for a, b in zip(plain, caption, strict=True)]
        length = math.sqrt(sum(value * value for value in middle)) or 1.0
        vectors.append([value / length for value in middle])
    return vectors


def plain_likeness(encoder: VisualEncoder, vectors: list[list[float]]) -> list[float]:
    """How much each query looks like a page of words, on average."""

    plain = _PLAIN.get(encoder)
    if plain is None:
        plain = encoder.embed_images(
            [plain_page(seed, size) for seed, size in enumerate((18, 22, 26, 32))]
        )
        _PLAIN[encoder] = plain
    return [
        sum(sum(a * b for a, b in zip(vector, page, strict=True)) for page in plain) / len(plain)
        for vector in vectors
    ]
