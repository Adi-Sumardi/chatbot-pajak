"""Phase 5: local RAG for long chat attachments, attachment OCR, provider fallback."""

import uuid

import pytest
from sqlalchemy import select

from app.models.document import Document, DocumentChunk
from app.services import ai_service, attachment_service, local_llm


def _doc(text: str, name: str = "lampiran.pdf") -> Document:
    return Document(id=uuid.uuid4(), file_name=name, file_path="/x", doc_type="other", extracted_text=text)


# Toy embedding: one dimension per topic word, so similarity is predictable
TOPICS = ("ppn", "pph", "gaji", "sewa")


def _vec(text: str) -> list[float]:
    t = text.lower()
    return [float(t.count(w)) + 0.01 for w in TOPICS]


@pytest.fixture
def fake_embed(monkeypatch):
    calls: list[int] = []

    async def embed(texts, timeout=120.0):
        calls.append(len(texts))
        return [_vec(t) for t in texts]

    monkeypatch.setattr(local_llm.settings, "LOCAL_LLM_URL", "http://local")
    monkeypatch.setattr(local_llm, "embed", embed)
    return calls


def _long_text() -> str:
    sections = []
    for i in range(40):
        topic = TOPICS[i % 4]
        sections.append(f"Bagian {i}: pembahasan {topic} " + (f"{topic} detail " * 60))
    return "\n".join(sections)


class TestChunking:
    def test_chunks_respect_size_and_keep_all_text(self):
        text = _long_text()
        chunks = attachment_service.chunk_text(text, size=1200)
        assert all(len(c) <= 1200 for c in chunks)
        squash = lambda t: "".join(t.split())  # noqa: E731
        assert squash("".join(chunks)) == squash(text)

    def test_huge_single_line_is_split(self):
        chunks = attachment_service.chunk_text("x" * 3000, size=1000)
        assert [len(c) for c in chunks] == [1000, 1000, 1000]


@pytest.mark.asyncio
class TestBuildContext:
    async def test_short_attachment_is_sent_whole(self, db_session):
        doc = _doc("Faktur PPN 11% senilai 1.000.000")
        ctx = await attachment_service.build_context(db_session, [doc], "berapa PPN?")
        assert ctx == "### lampiran.pdf (other):\nFaktur PPN 11% senilai 1.000.000"

    async def test_long_attachment_without_local_model_is_truncated(self, db_session, monkeypatch):
        monkeypatch.setattr(local_llm.settings, "LOCAL_LLM_URL", "")
        ctx = await attachment_service.build_context(db_session, [_doc(_long_text())], "sewa")
        assert len(ctx) < attachment_service.settings.RAG_CONTEXT_CHARS + 500
        assert "dokumen dipotong" in ctx

    async def test_long_attachment_sends_only_relevant_chunks(
        self, db_session, superadmin_user, fake_embed, monkeypatch
    ):
        # 10 of the 40 sections are about "sewa"; a budget that fits about 10 chunks
        monkeypatch.setattr(attachment_service.settings, "RAG_CONTEXT_CHARS", 7500)
        doc = _doc(_long_text())
        doc.user_id = superadmin_user.id
        db_session.add(doc)
        await db_session.flush()

        ctx = await attachment_service.build_context(db_session, [doc], "bagaimana pajak sewa gedung?")
        assert ctx.startswith(attachment_service.RAG_NOTE)
        body = ctx.split("bagian yang relevan:\n", 1)[1]
        assert body.count("Bagian") >= 9
        assert "gaji detail" not in body and "ppn detail" not in body
        assert len(ctx) <= 7500 + 1000

        # Embeddings are stored: a second question only embeds the question
        stored = (await db_session.execute(
            select(DocumentChunk).where(DocumentChunk.document_id == doc.id))).scalars().all()
        assert len(stored) == len(attachment_service.chunk_text(doc.extracted_text))
        fake_embed.clear()
        ctx2 = await attachment_service.build_context(db_session, [doc], "potongan gaji karyawan")
        assert fake_embed == [1]
        assert "gaji detail" in ctx2

    async def test_embedding_failure_degrades_to_truncation(self, db_session, monkeypatch):
        async def down(texts, timeout=120.0):
            raise local_llm.LocalLLMError("connection refused")

        monkeypatch.setattr(local_llm.settings, "LOCAL_LLM_URL", "http://local")
        monkeypatch.setattr(local_llm, "embed", down)
        ctx = await attachment_service.build_context(db_session, [_doc(_long_text())], "sewa")
        assert "dokumen dipotong" in ctx


class TestAttachmentOCR:
    def test_needs_ocr(self, monkeypatch):
        from app.services import scan_ocr

        monkeypatch.setattr(scan_ocr, "is_available", lambda: True)
        assert attachment_service.needs_ocr("image/png", None)
        assert attachment_service.needs_ocr("application/pdf", "  ")
        assert not attachment_service.needs_ocr("application/pdf", "Faktur pajak " * 10)
        assert not attachment_service.needs_ocr("application/vnd.ms-excel", None)
        monkeypatch.setattr(scan_ocr, "is_available", lambda: False)
        assert not attachment_service.needs_ocr("image/png", None)


@pytest.mark.asyncio
class TestProviderFallback:
    async def _collect(self, gen):
        return [c async for c in gen]

    async def test_falls_back_when_primary_fails_before_answering(self, monkeypatch):
        async def claude_down(messages, system):
            raise RuntimeError("overloaded")
            yield  # pragma: no cover

        async def openai_ok(messages, system):
            yield "Jawaban"

        monkeypatch.setattr(ai_service, "stream_claude", claude_down)
        monkeypatch.setattr(ai_service, "stream_openai", openai_ok)
        monkeypatch.setattr(ai_service.settings, "OPENAI_API_KEY", "sk-test")
        out = await self._collect(ai_service.stream_chat([], "sys", "claude"))
        assert out[0].startswith("_Claude sedang tidak tersedia") and out[-1] == "Jawaban"

    async def test_failure_mid_answer_is_not_retried(self, monkeypatch):
        async def claude_breaks(messages, system):
            yield "Sebagian "
            raise RuntimeError("connection reset")

        async def openai_must_not_run(messages, system):
            raise AssertionError("fallback after partial answer")
            yield  # pragma: no cover

        monkeypatch.setattr(ai_service, "stream_claude", claude_breaks)
        monkeypatch.setattr(ai_service, "stream_openai", openai_must_not_run)
        monkeypatch.setattr(ai_service.settings, "OPENAI_API_KEY", "sk-test")
        with pytest.raises(RuntimeError):
            await self._collect(ai_service.stream_chat([], "sys", "claude"))

    async def test_no_fallback_without_backup_key(self, monkeypatch):
        async def openai_down(messages, system):
            raise RuntimeError("401")
            yield  # pragma: no cover

        monkeypatch.setattr(ai_service, "stream_openai", openai_down)
        monkeypatch.setattr(ai_service.settings, "ANTHROPIC_API_KEY", "")
        with pytest.raises(RuntimeError):
            await self._collect(ai_service.stream_chat([], "sys", "openai"))
