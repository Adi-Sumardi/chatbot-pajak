"""Tests for the background OCR queue and running-balance validation."""

import uuid
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

import pytest
from httpx import AsyncClient
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models.document import Document
from app.models.ocr_job import OCRJob
from app.models.ocr_result import OCRResult
from app.models.user import User
from app.services import ocr_service
from app.services.balance_check import check_running_balance
from app.tasks import ocr_worker
from tests.conftest import auth_header


# ---------------------------------------------------------------- balance check


def _r(debit=None, kredit=None, saldo=None):
    return {"debit": debit, "kredit": kredit, "saldo": saldo}


class TestRunningBalance:
    def test_consistent_statement(self):
        rows = [_r(saldo=1000), _r(kredit=500, saldo=1500), _r(debit=200, saldo=1300)]
        assert check_running_balance(rows) == [None, True, True]

    def test_flags_misread_row_only(self):
        # Row 2 saldo misread (1800 instead of 1500); row 3 is consistent with what's printed
        rows = [_r(saldo=1000), _r(kredit=500, saldo=1800), _r(debit=200, saldo=1600)]
        assert check_running_balance(rows) == [None, False, True]

    def test_misread_amount_flags_the_row(self):
        rows = [_r(saldo=1000), _r(kredit=300, saldo=1500)]  # kredit should be 500
        assert check_running_balance(rows) == [None, False]

    def test_saldo_printed_once_per_day(self):
        rows = [_r(saldo=1000), _r(debit=100), _r(debit=50), _r(kredit=25, saldo=875)]
        assert check_running_balance(rows) == [None, None, None, True]

    def test_tolerance_and_types(self):
        rows = [_r(saldo="1000.00"), _r(kredit=Decimal("500.40"), saldo=Decimal("1500"))]
        assert check_running_balance(rows, tolerance=1) == [None, True]
        assert check_running_balance(rows, tolerance=0) == [None, False]

    def test_works_on_orm_like_objects(self):
        class Row:
            def __init__(self, debit, kredit, saldo):
                self.debit, self.kredit, self.saldo = debit, kredit, saldo

        rows = [Row(None, None, 10), Row(5, None, 5)]
        assert check_running_balance(rows) == [None, True]

    def test_empty(self):
        assert check_running_balance([]) == []


# ---------------------------------------------------------------- helpers


def _pdf_bytes(pages: int = 1) -> bytes:
    """Build a minimal valid PDF with `pages` text pages (no PDF library needed)."""
    objs: list[bytes] = []
    page_ids = [3 + 2 * i for i in range(pages)]
    objs.append(b"<< /Type /Catalog /Pages 2 0 R >>")
    kids = " ".join(f"{p} 0 R" for p in page_ids).encode()
    objs.append(b"<< /Type /Pages /Kids [" + kids + b"] /Count " + str(pages).encode() + b" >>")
    font_id = 3 + 2 * pages
    for i, pid in enumerate(page_ids):
        stream = f"BT /F1 12 Tf 72 720 Td (REKENING KORAN halaman {i + 1}) Tj ET".encode()
        objs.append(
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents "
            + str(pid + 1).encode() + b" 0 R /Resources << /Font << /F1 "
            + str(font_id).encode() + b" 0 R >> >> >>"
        )
        objs.append(b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream")
    objs.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")

    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for n, body in enumerate(objs, 1):
        offsets.append(len(out))
        out += f"{n} 0 obj\n".encode() + body + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode()
    for off in offsets:
        out += f"{off:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return bytes(out)


@pytest.fixture
def session_factory(engine) -> async_sessionmaker[AsyncSession]:
    return async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)


async def _make_job(session_factory, user: User, tmp_path, **job_fields) -> uuid.UUID:
    pdf = tmp_path / f"{uuid.uuid4()}.pdf"
    pdf.write_bytes(_pdf_bytes())
    async with session_factory() as db:
        doc = Document(
            user_id=user.id, file_name="t.pdf", file_path=str(pdf),
            file_size=1, mime_type="application/pdf", doc_type="rekening_koran",
        )
        db.add(doc)
        await db.flush()
        job = OCRJob(user_id=user.id, document_id=doc.id, bank_name="bca", total_pages=1, **job_fields)
        db.add(job)
        await db.commit()
        return job.id


async def _clear_queue(session_factory) -> None:
    async with session_factory() as db:
        await db.execute(
            update(OCRJob).where(OCRJob.status.in_(["queued", "processing"])).values(status="failed")
        )
        await db.commit()


FAKE_ROWS = [
    {"row_number": 1, "tanggal": date(2026, 10, 1), "keterangan": "SALDO AWAL",
     "debit": None, "kredit": None, "saldo": Decimal("1000")},
    {"row_number": 2, "tanggal": date(2026, 10, 2), "keterangan": "TRF MASUK",
     "debit": None, "kredit": Decimal("500"), "saldo": Decimal("1500")},
    {"row_number": 3, "tanggal": date(2026, 10, 3), "keterangan": "BIAYA ADM",
     "debit": Decimal("20"), "kredit": None, "saldo": Decimal("1400")},  # should be 1480
]


# ---------------------------------------------------------------- API


@pytest.mark.asyncio
class TestScanEnqueues:
    async def test_scan_returns_queued_job_immediately(self, client: AsyncClient, staff_user: User):
        res = await client.post(
            "/api/v1/ocr/scan",
            headers=auth_header(staff_user),
            files={"file": ("bca.pdf", _pdf_bytes(3), "application/pdf")},
            data={"ai_model": "openai", "period_year": "2026"},
        )
        assert res.status_code == 202, res.text
        body = res.json()
        assert body["status"] == "queued"
        assert body["total_pages"] == 3
        assert body["processed_pages"] == 0
        assert body["ai_model"] == "openai"

        res = await client.get(f"/api/v1/ocr/jobs/{body['id']}", headers=auth_header(staff_user))
        assert res.status_code == 200
        assert res.json()["status"] == "queued"

    async def test_scan_rejects_unreadable_pdf(self, client: AsyncClient, staff_user: User):
        res = await client.post(
            "/api/v1/ocr/scan",
            headers=auth_header(staff_user),
            files={"file": ("broken.pdf", b"%PDF-1.4 not really a pdf", "application/pdf")},
        )
        assert res.status_code == 400
        assert "tidak bisa dibuka" in res.json()["detail"]

    async def test_scan_rejects_bad_year(self, client: AsyncClient, staff_user: User):
        res = await client.post(
            "/api/v1/ocr/scan",
            headers=auth_header(staff_user),
            files={"file": ("a.pdf", _pdf_bytes(), "application/pdf")},
            data={"period_year": "26"},
        )
        assert res.status_code == 400


# ---------------------------------------------------------------- worker


@pytest.mark.asyncio
class TestWorker:
    async def test_claim_and_process_job(self, session_factory, staff_user, tmp_path, monkeypatch):
        await _clear_queue(session_factory)
        job_id = await _make_job(session_factory, staff_user, tmp_path, status="queued", ai_model="claude")

        progress_seen = []

        async def fake_process_pdf(file_path, bank_name, year, ai_model, on_progress=None):
            assert ai_model == "claude"
            await on_progress(1)
            progress_seen.append(1)
            return [dict(r, source="cloud_llm") for r in FAKE_ROWS]

        monkeypatch.setattr(ocr_service, "process_pdf", fake_process_pdf)

        claimed = await ocr_worker.claim_next_job(session_factory)
        assert claimed == job_id
        assert await ocr_worker.claim_next_job(session_factory) is None  # nothing else queued

        await ocr_worker.process_job(job_id, session_factory)

        async with session_factory() as db:
            job = await db.get(OCRJob, job_id)
            assert job.status == "completed"
            assert job.processed_pages == 1
            assert job.attempts == 1
            rows = (
                await db.execute(
                    OCRResult.__table__.select()
                    .where(OCRResult.ocr_job_id == job_id)
                    .order_by(OCRResult.row_number)
                )
            ).all()
        assert progress_seen == [1]
        assert [r.balance_ok for r in rows] == [None, True, False]
        assert {r.source for r in rows} == {"cloud_llm"}

    async def test_extraction_error_marks_failed(self, session_factory, staff_user, tmp_path, monkeypatch):
        job_id = await _make_job(session_factory, staff_user, tmp_path, status="processing")

        async def boom(*args, **kwargs):
            raise RuntimeError("LLM down")

        monkeypatch.setattr(ocr_service, "process_pdf", boom)
        await ocr_worker.process_job(job_id, session_factory)

        async with session_factory() as db:
            job = await db.get(OCRJob, job_id)
            assert job.status == "failed"
            assert job.error_message

    async def test_scanned_pdf_fails_with_specific_message(self, session_factory, staff_user, tmp_path, monkeypatch):
        job_id = await _make_job(session_factory, staff_user, tmp_path, status="processing")

        async def scanned(*args, **kwargs):
            raise ocr_service.ScannedPDFError()

        monkeypatch.setattr(ocr_service, "process_pdf", scanned)
        await ocr_worker.process_job(job_id, session_factory)

        async with session_factory() as db:
            job = await db.get(OCRJob, job_id)
            assert job.status == "failed"
            assert "hasil scan" in job.error_message

    async def test_job_deleted_mid_processing_is_ignored(self, session_factory, staff_user, tmp_path, monkeypatch):
        job_id = await _make_job(session_factory, staff_user, tmp_path, status="processing")

        async def delete_then_return(*args, **kwargs):
            async with session_factory() as db:
                await db.delete(await db.get(OCRJob, job_id))
                await db.commit()
            return [dict(r, source="parser") for r in FAKE_ROWS]

        monkeypatch.setattr(ocr_service, "process_pdf", delete_then_return)
        await ocr_worker.process_job(job_id, session_factory)  # must not raise

        async with session_factory() as db:
            assert await db.get(OCRJob, job_id) is None

    async def test_stale_job_requeued_then_failed_after_max_attempts(
        self, session_factory, staff_user, tmp_path,
    ):
        old = datetime.now(timezone.utc) - timedelta(hours=1)
        retry_id = await _make_job(
            session_factory, staff_user, tmp_path, status="processing", attempts=1, started_at=old, heartbeat_at=old,
        )
        give_up_id = await _make_job(
            session_factory, staff_user, tmp_path, status="processing", attempts=2, started_at=old, heartbeat_at=old,
        )
        fresh_id = await _make_job(
            session_factory, staff_user, tmp_path, status="processing", attempts=1,
            started_at=datetime.now(timezone.utc), heartbeat_at=datetime.now(timezone.utc),
        )

        await ocr_worker.requeue_stale_jobs(session_factory)

        async with session_factory() as db:
            assert (await db.get(OCRJob, retry_id)).status == "queued"
            assert (await db.get(OCRJob, give_up_id)).status == "failed"
            assert (await db.get(OCRJob, fresh_id)).status == "processing"


@pytest.mark.asyncio
class TestWorkerLoop:
    async def test_loop_picks_up_notified_job(self, session_factory, staff_user, tmp_path, monkeypatch):
        import asyncio

        await _clear_queue(session_factory)

        async def fake(*args, **kwargs):
            return [dict(r, source="parser") for r in FAKE_ROWS]

        monkeypatch.setattr(ocr_service, "process_pdf", fake)
        monkeypatch.setattr(ocr_worker.settings, "OCR_WORKER_POLL_SECONDS", 30.0)  # prove notify wakes it

        stop = asyncio.Event()
        task = asyncio.create_task(ocr_worker.run_worker(session_factory, stop))
        try:
            await asyncio.sleep(0.2)  # let the worker go idle
            job_id = await _make_job(session_factory, staff_user, tmp_path, status="queued")
            ocr_worker.notify_new_job()
            for _ in range(50):
                async with session_factory() as db:
                    status = (await db.get(OCRJob, job_id)).status
                if status == "completed":
                    break
                await asyncio.sleep(0.1)
            assert status == "completed"
        finally:
            stop.set()
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass


# ---------------------------------------------------------------- manual correction


@pytest.mark.asyncio
class TestCorrection:
    async def test_correcting_row_revalidates_job(
        self, client: AsyncClient, session_factory, staff_user, tmp_path, monkeypatch,
    ):
        job_id = await _make_job(session_factory, staff_user, tmp_path, status="processing")

        async def fake(*args, **kwargs):
            return [dict(r, source="cloud_llm") for r in FAKE_ROWS]

        monkeypatch.setattr(ocr_service, "process_pdf", fake)
        await ocr_worker.process_job(job_id, session_factory)

        res = await client.get(f"/api/v1/ocr/jobs/{job_id}/results", headers=auth_header(staff_user))
        rows = res.json()
        assert [r["balance_ok"] for r in rows] == [None, True, False]

        # The debit was really 100, not 20
        res = await client.patch(
            f"/api/v1/ocr/results/{rows[2]['id']}",
            headers=auth_header(staff_user),
            json={"debit": "100"},
        )
        assert res.status_code == 200, res.text
        assert res.json()["source"] == "manual"
        assert res.json()["balance_ok"] is True

    async def test_correction_can_clear_a_field(
        self, client: AsyncClient, session_factory, staff_user, tmp_path, monkeypatch,
    ):
        job_id = await _make_job(session_factory, staff_user, tmp_path, status="processing")

        async def fake(*args, **kwargs):
            return [dict(r, source="parser") for r in FAKE_ROWS]

        monkeypatch.setattr(ocr_service, "process_pdf", fake)
        await ocr_worker.process_job(job_id, session_factory)

        res = await client.get(f"/api/v1/ocr/jobs/{job_id}/results", headers=auth_header(staff_user))
        row = res.json()[1]
        res = await client.patch(
            f"/api/v1/ocr/results/{row['id']}", headers=auth_header(staff_user), json={"kredit": None},
        )
        assert res.status_code == 200
        assert res.json()["kredit"] is None
        assert res.json()["is_corrected"] is True


@pytest.mark.asyncio
async def test_job_list_includes_file_name_and_row_count(client: AsyncClient, staff_user, session_factory, tmp_path):
    job_id = await _make_job(session_factory, staff_user, tmp_path, status="completed")
    async with session_factory() as db:
        for i in range(3):
            db.add(OCRResult(ocr_job_id=job_id, row_number=i + 1, keterangan=f"r{i}"))
        await db.commit()
    res = await client.get("/api/v1/ocr/jobs", headers=auth_header(staff_user))
    assert res.status_code == 200
    job = next(j for j in res.json() if j["id"] == str(job_id))
    assert job["file_name"] == "t.pdf"
    assert job["result_count"] == 3
    one = await client.get(f"/api/v1/ocr/jobs/{job_id}", headers=auth_header(staff_user))
    assert one.json()["file_name"] == "t.pdf" and one.json()["result_count"] == 3
