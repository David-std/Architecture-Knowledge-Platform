FROM python:3.12-slim

COPY --from=ghcr.io/astral-sh/uv:0.12.7 /uv /uvx /bin/

WORKDIR /app

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

# These are bounded local runtime tools, not heavyweight VLM/provider models.
# They make the default container capable of real OCR, scanned-PDF
# rasterization and video audio demux while Docling remains an opt-in extra.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       ffmpeg \
       poppler-utils \
       tesseract-ocr \
       tesseract-ocr-spa \
    && rm -rf /var/lib/apt/lists/*

COPY pyproject.toml uv.lock ./
COPY app ./app

# "visual" finds pages by what they show (ADR 0008): CPU PyTorch, about 1 GB.
# Empty leaves it out; then also set AKP_VISUAL_ENABLED=false.
ARG AKP_EXTRACTOR_EXTRAS=visual
RUN uv sync --locked --no-dev \
    $(for extra in ${AKP_EXTRACTOR_EXTRAS}; do echo --extra "$extra"; done)

# The image model is downloaded once and kept in this folder.
ENV HF_HOME=/var/lib/akp/models
VOLUME /var/lib/akp/models

ENV PATH="/app/.venv/bin:$PATH"

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8090"]
