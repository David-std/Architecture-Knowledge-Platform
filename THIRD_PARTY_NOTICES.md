# Third-party notices

Architecture Knowledge Platform (AKP) is proprietary software; see [LICENSE](LICENSE). It is built with, runs alongside or downloads the third-party components listed here, and each of them stays under its own license. Nothing in AKP's license limits the rights those licenses give you.

This file is generated from the [third-party license audit](docs/architecture/third-party-license-audit.md) of 2026-12-13, which records where each license was read and every component that needs no notice beyond its standard copyright and permission text. It lists the components with obligations that go beyond that: copyleft code shipped in AKP images, copyleft services AKP runs against, and the licenses of the model weights AKP requests at pinned revisions. When an image is rebuilt with different versions, regenerate this file from the audit.

## Shipped in the application image (Node)

### libvips (through `sharp`)

| Component                                                                        | Version | License           |
| -------------------------------------------------------------------------------- | ------- | ----------------- |
| `@img/sharp-libvips-linux-x64` (prebuilt libvips and its bundled libraries)      | 1.3.4   | LGPL-3.0-or-later |
| `sharp` / `@img/sharp-linux-x64` (loads it; used by `@huggingface/transformers`) | 0.35.5  | Apache-2.0        |

libvips is loaded dynamically as a separate shared library and is not statically linked into AKP; you may replace it with a modified build of a compatible version. The source of the prebuilt package, including the versions of libvips and each bundled library it was built from, is at [lovell/sharp-libvips, tag v1.3.4](https://github.com/lovell/sharp-libvips/tree/v1.3.4); libvips itself is at [libvips/libvips](https://github.com/libvips/libvips). The full LGPL-3.0 text ships with the package (`node_modules/@img/sharp-libvips-linux-x64/`) and is available at <https://www.gnu.org/licenses/lgpl-3.0.txt>.

### Spelling dictionary of Spanish

`dictionary-es` 4.0.0 is the Spanish dictionary of LibreOffice, by Santiago Bosio and the RLA-ES project, licensed under GPL-3.0, LGPL-3.0 or MPL-1.1 at the choice of whoever uses it. AKP uses it under **MPL-1.1**, unmodified, as data files. Its source is at <https://github.com/sbosio/rla-es> and in the [package](https://www.npmjs.com/package/dictionary-es/v/4.0.0), whose `license` file stays in the image.

### Marks of other products

The page that connects an assistant shows the marks of the products it names, from Simple Icons (CC0-1.0). The marks belong to their owners, who neither endorse AKP nor are affiliated with it.

### Attribution-only data

`caniuse-lite` 1.0.30001806 is licensed under CC-BY-4.0. Data © the [Can I use](https://caniuse.com/) contributors.

## Shipped in the extractor image (`apps/extractor/Dockerfile`)

The extractor image is built on `python:3.12-slim`, which is Debian 13 (trixie). The packages below are installed from the Debian archive at build time and are invoked by AKP only as separate programs (`subprocess`); AKP's code does not link to them.

| Debian package                                                     | Version current on 2026-12-13 | License                                                       | Use in AKP                                  |
| ------------------------------------------------------------------ | ----------------------------- | ------------------------------------------------------------- | ------------------------------------------- |
| `poppler-utils` (source `poppler`)                                 | 25.03.0-5+deb13u4             | GPL-2 / GPL-3 (some files Apache-2.0)                         | PDF page rasterization for OCR              |
| `ffmpeg`                                                           | 7:7.1.6-0+deb13u1             | GPL-2+ for Debian's build (LGPL-2.1+ for the libraries alone) | Demuxing audio from video for transcription |
| `tesseract-ocr` (source `tesseract`)                               | 5.5.0-1                       | Apache-2.0 (some files MIT)                                   | Local OCR                                   |
| `tesseract-ocr-spa`, `tesseract-ocr-eng` (source `tesseract-lang`) | 4.1.0-2                       | Apache-2.0                                                    | OCR language data                           |

Each package's complete copyright and license file stays in the image at `/usr/share/doc/<package>/copyright`.

### Written offer of source code for GPL components

The extractor image contains `poppler-utils` and `ffmpeg`, which are licensed under the GNU General Public License. The complete corresponding source code of every Debian package in an extractor image is available from the Debian source archive:

- poppler: <https://packages.debian.org/source/trixie/poppler> and <https://sources.debian.org/src/poppler/25.03.0-5+deb13u4/>
- ffmpeg: <https://packages.debian.org/source/trixie/ffmpeg> and <https://sources.debian.org/src/ffmpeg/7:7.1.6-0+deb13u1/>
- tesseract and tesseract-lang: <https://packages.debian.org/source/trixie/tesseract> and <https://packages.debian.org/source/trixie/tesseract-lang>

The image takes the versions the Debian archive serves when it is built. To find the exact versions in a particular image, run `dpkg-query -W poppler-utils ffmpeg tesseract-ocr` inside it; every version Debian has ever published stays retrievable at <https://snapshot.debian.org/>.

In addition, for at least three years after you receive an extractor image, the party that distributed it to you will provide, on written request, a complete machine-readable copy of the corresponding source code of the GPL-licensed packages in that image, for a charge no more than the cost of physically performing the distribution. This offer is valid for anyone in possession of the image.

### Python packages

The default extractor install contains `certifi` 2026.7.22 under MPL-2.0; it is unmodified and its source is at <https://pypi.org/project/certifi/2026.7.22/>. Every other default Python package is MIT, BSD, ISC, Apache-2.0 or PSF-2.0. The wheel of `opencv-python-headless` 5.1.0.95 (Apache-2.0) contains the FFmpeg libraries under LGPL-2.1, loaded dynamically: you may replace them; their source is at <https://github.com/opencv/opencv-python>. The image also contains the `visual` extra (PyTorch for processors, Transformers, pypdfium2, all under permissive licenses) unless it was built with `AKP_EXTRACTOR_EXTRAS=`. The opt-in `docling-cpu` extra is installed by the operator, not shipped in the image; its licenses are in the audit.

## Run alongside AKP, pulled by the operator

| Component                                                          | Pin                                                                       | License                                                        |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------- | -------------------------------------------------------------- |
| MinIO server (`cgr.dev/chainguard/minio`, in `docker-compose.yml`) | `sha256:bd014394a80898e68c149f2311fdf8d5a2c2f3bb2c33b9327ae6d02b4b065ae1` | [AGPL-3.0](https://github.com/minio/minio/blob/master/LICENSE) |

AKP does not distribute MinIO: the operator's Docker pulls the image from its publisher. AKP uses it unmodified, as a separate program, through the S3 API. Anyone who modifies MinIO and offers it to users over a network must offer those users the modified source under the AGPL-3.0.

## Models requested at pinned revisions

AKP does not ship model weights. The operator's installation downloads them on first use (or the operator places them in `AKP_MODEL_CACHE_DIR`), from the revisions below. Anyone who redistributes the weights must comply with their licenses.

| Model                                                                                                                                 | Revision                                   | License                                                                                                                                  | Used by                                    |
| ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| [intfloat/multilingual-e5-small](https://huggingface.co/intfloat/multilingual-e5-small)                                               | `614241f622f53c4eeff9890bdc4f31cfecc418b3` | MIT                                                                                                                                      | Local embeddings                           |
| [onnx-community/bge-reranker-v2-m3-ONNX](https://huggingface.co/onnx-community/bge-reranker-v2-m3-ONNX)                               | `6f5ff65298512715a1e669753bc754d2bc8f367b` | None declared; base [BAAI/bge-reranker-v2-m3](https://huggingface.co/BAAI/bge-reranker-v2-m3) is Apache-2.0                              | Local reranker and evidence verifier       |
| [onnx-community/xlm-roberta-base-squad2-distilled-ONNX](https://huggingface.co/onnx-community/xlm-roberta-base-squad2-distilled-ONNX) | `484112fae76dde6ad01b640192d559cbc2d488e1` | None declared; base [deepset/xlm-roberta-base-squad2-distilled](https://huggingface.co/deepset/xlm-roberta-base-squad2-distilled) is MIT | Extractive QA evidence verifier            |
| [dewdev/mdeberta-v3-base-squad2-onnx](https://huggingface.co/dewdev/mdeberta-v3-base-squad2-onnx)                                     | `8e70bb4dd7955b69e39e0c7347302e536a4b5f27` | MIT; base [microsoft/mdeberta-v3-base](https://huggingface.co/microsoft/mdeberta-v3-base) is MIT                                         | Reading of the first passages              |
| [Xenova/opus-mt-es-en](https://huggingface.co/Xenova/opus-mt-es-en)                                                                   | `eadfd7c658a9d8929ac3b8e996b68a68e2c7d480` | None declared; base [Helsinki-NLP/opus-mt-es-en](https://huggingface.co/Helsinki-NLP/opus-mt-es-en) is Apache-2.0                        | Translation of the question                |
| [Xenova/opus-mt-en-es](https://huggingface.co/Xenova/opus-mt-en-es)                                                                   | `4b002a4c7edd54a7ced58877258b87f7efd3f892` | None declared; base [Helsinki-NLP/opus-mt-en-es](https://huggingface.co/Helsinki-NLP/opus-mt-en-es) is Apache-2.0                        | Translation of the question                |
| [google/siglip2-base-patch16-224](https://huggingface.co/google/siglip2-base-patch16-224)                                             | `75de2d55ec2d0b4efc50b3e9ad70dba96a7b2fa2` | Apache-2.0                                                                                                                               | Visual page channel (`visual` extra)       |
| [docling-project/docling-layout-heron](https://huggingface.co/docling-project/docling-layout-heron)                                   | `8f39ad3c0b4c58e9c2d2c84a38465abf757272d8` | Apache-2.0                                                                                                                               | Docling layout (`docling-cpu` extra)       |
| [docling-project/docling-models](https://huggingface.co/docling-project/docling-models) (TableFormer)                                 | tag `v2.3.0` (chosen by Docling)           | CDLA-Permissive-2.0 and Apache-2.0                                                                                                       | Docling table structure                    |
| [RapidAI/RapidOCR](https://www.modelscope.cn/models/RapidAI/RapidOCR) PP-OCRv6 models                                                 | inside the `rapidocr` 3.10.1 package       | Apache-2.0                                                                                                                               | Local OCR (shipped in the extractor image) |
| Tesseract language data (`tesseract-ocr-spa`, `tesseract-ocr-eng`)                                                                    | Debian package version above               | Apache-2.0                                                                                                                               | Local OCR (shipped in the extractor image) |

Models used only by evaluation scripts, and local LLMs the operator pulls into Ollama (including `gemma3:4b` under the [Gemma Terms of Use](https://ai.google.dev/gemma/terms) and `llama3.2:3b` under the [Llama 3.2 Community License](https://www.llama.com/llama3_2/license/)), are listed with their licenses in the audit. AKP neither ships nor downloads them as part of the product.
