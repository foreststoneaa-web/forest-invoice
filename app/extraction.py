"""Receipt image reading with Claude.

The reader is instructed to transcribe only what is printed. Missing values are
returned as null and anything doubtful is listed in `unclear_points`, which the
service layer turns into open issues for the operator to confirm.
"""
from __future__ import annotations

import base64
import io
import json
import logging
from pathlib import Path
from typing import Protocol, Sequence

from PIL import Image, ImageOps

from . import config
from .models import ExtractedReceipt, strict_schema

log = logging.getLogger(__name__)

try:  # iPhone HEIC support when pillow-heif is installed
    import pillow_heif  # type: ignore

    pillow_heif.register_heif_opener()
except Exception:  # pragma: no cover
    pass


class ExtractionError(Exception):
    pass


SYSTEM_PROMPT = """You transcribe purchase receipts, store invoices and order confirmations for an import bookkeeping system.

Rules:
- Transcribe only what is printed in the image. Never infer, estimate, round, or fill in a value that is not visible. Use an empty string "" for anything not printed.
- Keep product descriptions in the original language exactly as printed (abbreviations included). Provide description_en as a faithful English rendering when you can; otherwise "".
- A line is a product only if it represents merchandise. Tax, fees, discounts, deposits, tips, subtotals and totals are not products (is_product=false) but should still be listed so the operator can see them.
- If quantity is not printed on a line, quantity is "" even if it is probably 1.
- Do not derive country or currency from assumptions. Report them only when the receipt itself shows them.
- List every uncertainty (blurred digits, cut-off lines, unreadable text, multiple possible readings) in unclear_points in short English sentences.
- If several images are given they are pages/parts of the same receipt; merge them into one result without duplicating lines that overlap.
- If the image is not a receipt, set is_receipt=false and explain in unclear_points."""

USER_PROMPT = "Transcribe this receipt into the required JSON structure."

MAX_EDGE = 1568
MAX_IMAGE_BYTES = 4 * 1024 * 1024


class Extractor(Protocol):
    def extract(self, images: Sequence[tuple[bytes, str]]) -> tuple[ExtractedReceipt, str]: ...


def prepare_image(data: bytes) -> tuple[bytes, str]:
    """Normalise an uploaded photo for the API: honour EXIF rotation, convert
    HEIC/PNG/etc. to JPEG, cap the long edge and the byte size."""
    img = Image.open(io.BytesIO(data))
    img = ImageOps.exif_transpose(img)
    if img.mode not in ("RGB", "L"):
        img = img.convert("RGB")
    w, h = img.size
    scale = min(1.0, MAX_EDGE / max(w, h))
    if scale < 1.0:
        img = img.resize((max(1, int(w * scale)), max(1, int(h * scale))), Image.LANCZOS)
    quality = 90
    while True:
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=quality, optimize=True)
        out = buf.getvalue()
        if len(out) <= MAX_IMAGE_BYTES or quality <= 50:
            return out, "image/jpeg"
        quality -= 10


class ClaudeExtractor:
    def __init__(self, model: str | None = None):
        import anthropic

        self._anthropic = anthropic
        self.client = anthropic.Anthropic()
        self.model = model or config.CLAUDE_MODEL
        self.schema = strict_schema(ExtractedReceipt)

    def extract(self, images: Sequence[tuple[bytes, str]]) -> tuple[ExtractedReceipt, str]:
        if not images:
            raise ExtractionError("no images")
        content = []
        for data, _mime in images:
            jpeg, mime = prepare_image(data)
            content.append(
                {
                    "type": "image",
                    "source": {
                        "type": "base64",
                        "media_type": mime,
                        "data": base64.standard_b64encode(jpeg).decode("ascii"),
                    },
                }
            )
        content.append({"type": "text", "text": USER_PROMPT})

        anthropic = self._anthropic
        try:
            response = self.client.beta.messages.create(
                model=self.model,
                max_tokens=16000,
                system=[{"type": "text", "text": SYSTEM_PROMPT, "cache_control": {"type": "ephemeral"}}],
                messages=[{"role": "user", "content": content}],
                output_config={
                    "effort": "high",
                    "format": {"type": "json_schema", "schema": self.schema},
                },
                betas=["server-side-fallback-2026-07-01"],
                fallbacks="default",
            )
        except anthropic.AuthenticationError as e:
            raise ExtractionError("Claude API key is missing or invalid (ANTHROPIC_API_KEY).") from e
        except anthropic.RateLimitError as e:
            raise ExtractionError("Claude API rate limit reached. Try again in a minute.") from e
        except anthropic.APIStatusError as e:
            raise ExtractionError(f"Claude API error {e.status_code}: {e.message}") from e
        except anthropic.APIConnectionError as e:
            raise ExtractionError("Could not reach the Claude API (network).") from e

        if response.stop_reason == "refusal":
            detail = ""
            if getattr(response, "stop_details", None) is not None:
                detail = f" ({response.stop_details.category}: {response.stop_details.explanation})"
            raise ExtractionError("The model declined to read this image" + detail)
        if response.stop_reason == "max_tokens":
            raise ExtractionError("The receipt transcription was cut off (max_tokens). Try fewer images per receipt.")

        text = "".join(b.text for b in response.content if b.type == "text")
        if not text.strip():
            raise ExtractionError("Empty response from the model.")
        try:
            parsed = ExtractedReceipt.model_validate_json(text)
        except Exception as e:  # pydantic ValidationError / JSON error
            log.error("unparseable extraction: %s", text[:2000])
            raise ExtractionError(f"Could not parse model output: {e}") from e
        served_model = getattr(response, "model", None) or self.model
        return parsed, served_model


class MockExtractor:
    """Used by tests and offline demos. Reads tests/fixtures/<name>.json where the
    name comes from a sidecar dict set via `set_next`, or a default fixture."""

    def __init__(self, fixture_dir: Path | None = None):
        self.fixture_dir = fixture_dir or (config.BASE_DIR / "tests" / "fixtures")
        self.next_fixture = "receipt_us_target.json"

    def set_next(self, name: str) -> None:
        self.next_fixture = name

    def extract(self, images: Sequence[tuple[bytes, str]]) -> tuple[ExtractedReceipt, str]:
        path = self.fixture_dir / self.next_fixture
        data = json.loads(path.read_text(encoding="utf-8"))
        return ExtractedReceipt.model_validate(data), "mock"


_extractor: Extractor | None = None


def get_extractor() -> Extractor:
    global _extractor
    if _extractor is None:
        _extractor = MockExtractor() if config.EXTRACTOR == "mock" else ClaudeExtractor()
    return _extractor


def set_extractor(extractor: Extractor | None) -> None:
    global _extractor
    _extractor = extractor
