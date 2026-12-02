"""Chat attachments (phase 5): OCR for scanned uploads, and local RAG.

Short attachments go to the chat model whole, as before. Long ones are split
into chunks, embedded locally (bge-m3 via Ollama) and only the chunks most
relevant to the user's question are sent: fewer tokens, and less of the
document leaves the server. Without the local model, long attachments are cut
to the same budget from the start of each document.
"""

import asyncio
import logging
import math
import uuid

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.database import async_session
from app.models.document import Document, DocumentChunk
from app.services import local_llm

logger = logging.getLogger(__name__)
settings = get_settings()

EMBED_BATCH = 16
_background: set[asyncio.Task] = set()  # keep references so tasks are not garbage-collected


def _schedule(coro) -> None:
    task = asyncio.create_task(coro)
    _background.add(task)
    task.add_done_callback(_background.discard)


# ── formatting ──────────────────────────────────────────────────────────────


def _doc_header(doc: Document) -> str:
    return f"### {doc.file_name} ({doc.doc_type or 'dokumen'})"


def full_context(docs: list[Document]) -> str | None:
    parts = [f"{_doc_header(d)}:\n{d.extracted_text}" for d in docs if d.extracted_text]
    return "\n\n".join(parts) or None


def truncated_context(docs: list[Document], budget: int) -> str | None:
    """Fallback without embeddings: the start of each document, budget shared equally."""
    docs = [d for d in docs if d.extracted_text]
    if not docs:
        return None
    share = max(budget // len(docs), 1000)
    parts = []
    for d in docs:
        text = d.extracted_text
        if len(text) > share:
            text = text[:share] + f"\n[... dokumen dipotong, {len(d.extracted_text) - share:,} karakter tidak disertakan ...]"
        parts.append(f"{_doc_header(d)}:\n{text}")
    return "\n\n".join(parts)


# ── chunking + embeddings ───────────────────────────────────────────────────


def chunk_text(text: str, size: int | None = None) -> list[str]:
    """Split on line boundaries into chunks of at most ~size characters."""
    size = size or settings.RAG_CHUNK_CHARS
    chunks: list[str] = []
    current: list[str] = []
    length = 0
    for line in text.splitlines():
        while len(line) > size:  # a single huge line (tables flattened by PDF extraction)
            if current:
                chunks.append("\n".join(current))
                current, length = [], 0
            chunks.append(line[:size])
            line = line[size:]
        if length + len(line) + 1 > size and current:
            chunks.append("\n".join(current))
            current, length = [], 0
        current.append(line)
        length += len(line) + 1
    if current:
        chunks.append("\n".join(current))
    return [c for c in (c.strip() for c in chunks) if c]


async def ensure_chunks(db: AsyncSession, doc: Document) -> list[DocumentChunk]:
    """The document's chunks for the current embedding model, embedding them if needed."""
    model = settings.LOCAL_EMBED_MODEL
    existing = (
        await db.execute(
            select(DocumentChunk)
            .where(DocumentChunk.document_id == doc.id, DocumentChunk.model == model)
            .order_by(DocumentChunk.chunk_index)
        )
    ).scalars().all()
    if existing:
        return list(existing)

    texts = chunk_text(doc.extracted_text or "")
    vectors: list[list[float]] = []
    for i in range(0, len(texts), EMBED_BATCH):
        vectors += await local_llm.embed(texts[i:i + EMBED_BATCH])
    await db.execute(delete(DocumentChunk).where(DocumentChunk.document_id == doc.id))
    chunks = [
        DocumentChunk(document_id=doc.id, chunk_index=i, content=t, embedding=v, model=model)
        for i, (t, v) in enumerate(zip(texts, vectors))
    ]
    db.add_all(chunks)
    await db.flush()
    return chunks


def _cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


def select_chunks(
    ranked_docs: list[tuple[Document, list[DocumentChunk]]], query_vec: list[float], budget: int
) -> str:
    """Most similar chunks up to budget, printed per document in reading order."""
    scored = [
        (_cosine(query_vec, c.embedding), d_idx, c)
        for d_idx, (_, chunks) in enumerate(ranked_docs)
        for c in chunks
    ]
    scored.sort(key=lambda s: s[0], reverse=True)
    picked: dict[int, list[DocumentChunk]] = {}
    used = 0
    for _, d_idx, c in scored:
        if used + len(c.content) > budget and used:
            continue
        picked.setdefault(d_idx, []).append(c)
        used += len(c.content)
        if used >= budget:
            break

    parts = []
    for d_idx, (doc, chunks) in enumerate(ranked_docs):
        sel = sorted(picked.get(d_idx, []), key=lambda c: c.chunk_index)
        if not sel:
            parts.append(f"{_doc_header(doc)}: (tidak ada bagian yang relevan dengan pertanyaan ini)")
            continue
        body = "\n[...]\n".join(c.content for c in sel)
        parts.append(f"{_doc_header(doc)} — {len(sel)} dari {len(chunks)} bagian yang relevan:\n{body}")
    return "\n\n".join(parts)


RAG_NOTE = (
    "Catatan: lampiran panjang tidak disertakan utuh. Hanya bagian yang paling relevan "
    "dengan pertanyaan terakhir yang ditampilkan; bila informasi yang dibutuhkan tidak "
    "ada, katakan begitu dan minta pengguna menyebut bagian yang dimaksud."
)


async def build_context(db: AsyncSession, docs: list[Document], question: str) -> str | None:
    """Attachment text for the system prompt, cut to what fits (see module docstring)."""
    docs = [d for d in docs if d.extracted_text]
    full = full_context(docs)
    if full is None or len(full) <= settings.RAG_FULL_TEXT_CHARS:
        return full
    budget = settings.RAG_CONTEXT_CHARS
    if not local_llm.is_enabled():
        return truncated_context(docs, budget)
    try:
        ranked = [(d, await ensure_chunks(db, d)) for d in docs]
        query_vec = (await local_llm.embed([question[-2000:]]))[0]
    except Exception as e:  # embedding model down: degrade, never break the chat
        logger.warning(f"RAG unavailable ({e}); sending truncated attachments")
        return truncated_context(docs, budget)
    return f"{RAG_NOTE}\n\n{select_chunks(ranked, query_vec, budget)}"


async def _prepare_chunks(document_id: uuid.UUID) -> None:
    try:
        async with async_session() as db:
            doc = await db.get(Document, document_id)
            if doc and doc.extracted_text and len(doc.extracted_text) > settings.RAG_FULL_TEXT_CHARS:
                await ensure_chunks(db, doc)
                await db.commit()
    except Exception as e:
        logger.warning(f"Pre-embedding document {document_id} failed: {e}")


def prepare_chunks_later(document_id: uuid.UUID) -> None:
    """Embed a long document in the background (on attach) so the first answer is not delayed."""
    if local_llm.is_enabled():
        _schedule(_prepare_chunks(document_id))


# ── OCR for scanned attachments ─────────────────────────────────────────────


def _ocr_text(path: str, max_pages: int) -> str:
    import pymupdf

    from app.services import scan_ocr
    from app.services.ocr_service import _words_to_text

    with pymupdf.open(path) as doc:  # also opens JPG/PNG as a one-page document
        n = min(len(doc), max_pages)
    pages = []
    for i in range(n):
        text = _words_to_text(scan_ocr.ocr_page_words(path, i))
        if text.strip():
            pages.append(text)
    return "\n\n".join(pages)


def needs_ocr(mime_type: str | None, extracted: str | None) -> bool:
    from app.services import scan_ocr

    if not scan_ocr.is_available():
        return False
    if mime_type in ("image/jpeg", "image/png"):
        return True
    return mime_type == "application/pdf" and len((extracted or "").strip()) < 50


async def _ocr_document(document_id: uuid.UUID) -> None:
    try:
        doc = None
        for _ in range(20):  # the upload request commits after the response is built
            async with async_session() as db:
                doc = await db.get(Document, document_id)
            if doc:
                break
            await asyncio.sleep(0.5)
        if doc is None:
            return
        text = await asyncio.to_thread(_ocr_text, doc.file_path, settings.ATTACHMENT_OCR_MAX_PAGES)
        if not text.strip():
            return
        async with async_session() as db:
            doc = await db.get(Document, document_id)
            if doc is None:
                return
            doc.extracted_text = text
            doc.metadata_ = {**(doc.metadata_ or {}), "ocr": True}
            await db.commit()
        logger.warning(f"Attachment OCR: document {document_id}, {len(text)} chars")
        prepare_chunks_later(document_id)
    except Exception as e:
        logger.warning(f"Attachment OCR failed for {document_id}: {e}")


def ocr_later(document_id: uuid.UUID) -> None:
    """OCR a scanned PDF or photo in the background (seconds per page)."""
    _schedule(_ocr_document(document_id))
