"""OCR for scanned / photographed PDF pages (phase 4).

A page without a text layer is rendered to an image and read by an OCR engine.
The result is a list of words with positions in PDF points — the same shape
pdfplumber's extract_words() returns — so the word-position layout parser and
the running-balance validation work on scans exactly as on native PDFs.

Engines:
  rapidocr   PaddleOCR's PP-OCR models on ONNX Runtime (CPU by default).
             Returns text *lines*; words get x positions by splitting the line
             box proportionally to character offsets, which keeps amounts such
             as "10,025,000.00" in one piece.
  tesseract  Fallback. Returns words directly.

Everything here is synchronous and CPU/GPU bound: call it from a worker thread.
"""

import logging
import math
import shutil
import threading
from functools import lru_cache
from statistics import median

from app.config import get_settings

logger = logging.getLogger(__name__)
settings = get_settings()

_engine_lock = threading.Lock()  # one OCR call at a time: models are not re-entrant, RAM/VRAM is shared


class OCRUnavailableError(Exception):
    pass


@lru_cache(maxsize=1)
def engine_name() -> str | None:
    """The OCR engine in use, or None when scanned pages cannot be read."""
    wanted = settings.OCR_ENGINE
    if wanted == "off":
        return None
    if wanted in ("auto", "rapidocr"):
        try:
            import rapidocr  # noqa: F401
            import onnxruntime  # noqa: F401
            return "rapidocr"
        except ImportError:
            if wanted == "rapidocr":
                logger.warning("OCR_ENGINE=rapidocr but rapidocr/onnxruntime is not installed")
                return None
    if wanted in ("auto", "tesseract"):
        try:
            import pytesseract  # noqa: F401
        except ImportError:
            return None
        if shutil.which("tesseract"):
            return "tesseract"
        logger.warning("pytesseract installed but the tesseract binary is missing")
    return None


def is_available() -> bool:
    return engine_name() is not None


@lru_cache(maxsize=1)
def _rapidocr():
    from rapidocr import RapidOCR

    params = {"EngineConfig.onnxruntime.use_cuda": True} if settings.OCR_USE_GPU else None
    return RapidOCR(params=params) if params else RapidOCR()


def _render(pdf_path: str, page_index: int, dpi: int):
    """Page as an RGB numpy array (page rotation applied)."""
    import numpy as np
    import pymupdf

    with pymupdf.open(pdf_path) as doc:
        pix = doc[page_index].get_pixmap(dpi=dpi, colorspace=pymupdf.csRGB, alpha=False)
        return np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.h, pix.w, 3).copy()


def _deskew_angle(boxes) -> float:
    """Median baseline angle (radians) of the wider text boxes; 0 if unsure."""
    angles = []
    for b in boxes:
        (x0, y0), (x1, y1) = b[0], b[1]
        if x1 - x0 > 80:
            angles.append(math.atan2(y1 - y0, x1 - x0))
    if len(angles) < 5:
        return 0.0
    a = median(angles)
    return a if abs(a) < math.radians(10) else 0.0  # larger means a rotated page, not skew


def lines_to_words(boxes, texts, scale: float) -> list[dict]:
    """Split OCR text lines into positioned words (PDF points).

    The page is de-skewed first so that cells of one statement row share a
    baseline. "top" is the line's vertical centre: rows group more reliably on
    centres than on box tops, whose height varies with the glyphs in the box.
    """
    angle = _deskew_angle(boxes)
    cos_a, sin_a = math.cos(-angle), math.sin(-angle)

    def rot(x, y):
        return x * cos_a - y * sin_a, x * sin_a + y * cos_a

    words: list[dict] = []
    for box, text in zip(boxes, texts):
        text = (text or "").strip()
        if not text:
            continue
        pts = [rot(float(x), float(y)) for x, y in box]
        xs, ys = [p[0] for p in pts], [p[1] for p in pts]
        x0, x1 = min(xs), max(xs)
        cy = (min(ys) + max(ys)) / 2
        char_w = (x1 - x0) / max(len(text), 1)
        pos = 0
        for token in text.split():
            start = text.index(token, pos)
            pos = start + len(token)
            words.append({
                "text": token,
                "x0": (x0 + start * char_w) * scale,
                "x1": (x0 + pos * char_w) * scale,
                "top": cy * scale,
                "bottom": cy * scale,
            })
    return words


def _ocr_rapid(img) -> list[dict]:
    with _engine_lock:
        result = _rapidocr()(img)
    if result.boxes is None or not result.txts:
        return []
    return lines_to_words(result.boxes, result.txts, 72.0 / settings.OCR_DPI)


def _ocr_tesseract(img) -> list[dict]:
    import pytesseract

    with _engine_lock:
        data = pytesseract.image_to_data(
            img, lang=settings.OCR_TESSERACT_LANG, config="--psm 6",
            output_type=pytesseract.Output.DICT,
        )
    scale = 72.0 / settings.OCR_DPI
    words = []
    for text, conf, left, top, w, h in zip(
        data["text"], data["conf"], data["left"], data["top"], data["width"], data["height"]
    ):
        text = (text or "").strip()
        if not text or float(conf) < 0:
            continue
        cy = top + h / 2
        words.append({
            "text": text,
            "x0": left * scale,
            "x1": (left + w) * scale,
            "top": cy * scale,
            "bottom": cy * scale,
        })
    return words


def ocr_page_words(pdf_path: str, page_index: int) -> list[dict]:
    """OCR one page (0-based). Raises OCRUnavailableError if no engine is configured."""
    engine = engine_name()
    if engine is None:
        raise OCRUnavailableError("no OCR engine available")
    img = _render(pdf_path, page_index, settings.OCR_DPI)
    if engine == "rapidocr":
        return _ocr_rapid(img)
    return _ocr_tesseract(img)
