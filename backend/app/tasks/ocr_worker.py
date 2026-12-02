"""In-process, database-backed OCR job queue.

POST /ocr/scan only stores the file and inserts a job with status="queued".
A worker loop running inside each uvicorn process claims queued jobs one at a
time and processes them in the background, reporting progress per page.

Why no Redis/arq yet: phase 1 runs on the existing VPS without new services.
Postgres already gives us what a small queue needs:
- claiming uses SELECT ... FOR UPDATE SKIP LOCKED, so with `uvicorn --workers 2`
  each job is picked up by exactly one process;
- a running job writes heartbeat_at periodically; if a process dies mid-job,
  another worker sees the stale heartbeat and requeues it (up to
  OCR_JOB_MAX_ATTEMPTS, after which the job is marked failed).
Swap for arq + Redis when the GPU worker moves to its own process (phase 3).
"""

import asyncio
import logging
import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.config import get_settings
from app.models.document import Document
from app.models.ocr_job import OCRJob
from app.models.ocr_result import OCRResult
from app.services.balance_check import check_running_balance

logger = logging.getLogger(__name__)
settings = get_settings()

FAILED_MESSAGE = "Gagal memproses file PDF. Pastikan file tidak rusak atau terkunci password."
GAVE_UP_MESSAGE = "Proses berhenti berulang kali. Silakan scan ulang atau hubungi admin."

_wake = asyncio.Event()


def notify_new_job() -> None:
    """Wake the worker in this process immediately instead of waiting for the next poll."""
    _wake.set()


def _now() -> datetime:
    return datetime.now(timezone.utc)


async def requeue_stale_jobs(session_factory: async_sessionmaker[AsyncSession]) -> int:
    """Requeue jobs whose worker stopped sending heartbeats; fail ones out of attempts."""
    cutoff = _now() - timedelta(seconds=settings.OCR_JOB_STALE_SECONDS)
    async with session_factory() as db:
        stale = (OCRJob.status == "processing") & (
            (OCRJob.heartbeat_at < cutoff) | (OCRJob.heartbeat_at.is_(None) & (OCRJob.started_at < cutoff))
        )
        failed = await db.execute(
            update(OCRJob)
            .where(stale, OCRJob.attempts >= settings.OCR_JOB_MAX_ATTEMPTS)
            .values(status="failed", error_message=GAVE_UP_MESSAGE, completed_at=_now())
        )
        requeued = await db.execute(
            update(OCRJob)
            .where(stale, OCRJob.attempts < settings.OCR_JOB_MAX_ATTEMPTS)
            .values(status="queued", processed_pages=0)
        )
        await db.commit()
    if failed.rowcount or requeued.rowcount:
        logger.warning(f"OCR worker: requeued {requeued.rowcount} stale job(s), failed {failed.rowcount}")
    return requeued.rowcount


async def claim_next_job(session_factory: async_sessionmaker[AsyncSession]) -> uuid.UUID | None:
    """Atomically move the oldest queued job to processing and return its id."""
    async with session_factory() as db:
        job = (
            await db.execute(
                select(OCRJob)
                .where(OCRJob.status == "queued")
                .order_by(OCRJob.created_at)
                .limit(1)
                .with_for_update(skip_locked=True)
            )
        ).scalar_one_or_none()
        if job is None:
            await db.rollback()
            return None
        job.status = "processing"
        job.attempts = (job.attempts or 0) + 1
        job.started_at = _now()
        job.heartbeat_at = _now()
        job.processed_pages = 0
        job.error_message = None
        await db.commit()
        return job.id


async def _set_job_fields(session_factory, job_id: uuid.UUID, **values) -> None:
    async with session_factory() as db:
        await db.execute(update(OCRJob).where(OCRJob.id == job_id).values(**values))
        await db.commit()


async def process_job(job_id: uuid.UUID, session_factory: async_sessionmaker[AsyncSession]) -> None:
    """Run extraction for one claimed job and store its rows. Never raises."""
    from app.services.ocr_service import ScannedPDFError, process_pdf  # heavy import; keep module import cheap

    async with session_factory() as db:
        row = (
            await db.execute(
                select(OCRJob, Document.file_path)
                .join(Document, OCRJob.document_id == Document.id)
                .where(OCRJob.id == job_id)
            )
        ).first()
    if row is None:
        logger.warning(f"OCR job {job_id} vanished before processing (deleted by user?)")
        return
    job, file_path = row

    async def heartbeat_loop() -> None:
        while True:
            await asyncio.sleep(settings.OCR_JOB_HEARTBEAT_SECONDS)
            try:
                await _set_job_fields(session_factory, job_id, heartbeat_at=_now())
            except Exception as e:
                logger.warning(f"OCR job {job_id}: heartbeat failed: {e}")

    async def on_progress(pages_done: int) -> None:
        total = job.total_pages or pages_done
        await _set_job_fields(
            session_factory, job_id, processed_pages=min(pages_done, total), heartbeat_at=_now()
        )

    heartbeat = asyncio.create_task(heartbeat_loop())
    try:
        rows = await process_pdf(file_path, job.bank_name, job.period_year, job.ai_model, on_progress)
    except asyncio.CancelledError:
        # Server shutting down (deploy/restart): hand the job back without burning an attempt.
        try:
            await asyncio.wait_for(
                asyncio.shield(
                    _set_job_fields(
                        session_factory, job_id,
                        status="queued", processed_pages=0, attempts=max((job.attempts or 1) - 1, 0),
                    )
                ),
                timeout=5,
            )
        except BaseException:
            pass  # stale-heartbeat recovery will requeue it anyway
        raise
    except ScannedPDFError as e:
        logger.warning(f"OCR job {job_id}: image-only PDF, no text layer")
        await _safe_fail(session_factory, job_id, str(e))
        return
    except Exception as e:
        logger.error(f"OCR job {job_id} failed: {e}", exc_info=True)
        await _safe_fail(session_factory, job_id)
        return
    finally:
        heartbeat.cancel()

    verdicts = check_running_balance(rows, settings.OCR_BALANCE_TOLERANCE)
    try:
        async with session_factory() as db:
            # Lock the job row; if the user deleted it meanwhile, drop the results.
            current = (
                await db.execute(select(OCRJob).where(OCRJob.id == job_id).with_for_update())
            ).scalar_one_or_none()
            if current is None or current.status != "processing":
                logger.warning(f"OCR job {job_id} deleted or reassigned during processing; discarding rows")
                return
            # A retried job may have rows from an attempt that died before commit
            await db.execute(delete(OCRResult).where(OCRResult.ocr_job_id == job_id))
            for r, ok in zip(rows, verdicts):
                db.add(
                    OCRResult(
                        ocr_job_id=job_id,
                        page_number=r.get("page_number"),
                        row_number=r["row_number"],
                        tanggal=r.get("tanggal"),
                        keterangan=r.get("keterangan"),
                        debit=r.get("debit"),
                        kredit=r.get("kredit"),
                        saldo=r.get("saldo"),
                        raw_text=r.get("raw_text"),
                        source=r.get("source"),
                        balance_ok=ok,
                    )
                )
            current.status = "completed"
            current.processed_pages = current.total_pages or 0
            current.completed_at = _now()
            current.heartbeat_at = _now()
            await db.commit()
        mismatches = sum(1 for v in verdicts if v is False)
        logger.info(f"OCR job {job_id} completed: {len(rows)} rows, {mismatches} balance mismatch(es)")
    except Exception as e:
        logger.error(f"OCR job {job_id}: saving results failed: {e}", exc_info=True)
        await _safe_fail(session_factory, job_id)


async def _safe_fail(session_factory, job_id: uuid.UUID, message: str = FAILED_MESSAGE) -> None:
    try:
        await _set_job_fields(
            session_factory, job_id, status="failed", error_message=message, completed_at=_now()
        )
    except Exception as e:
        logger.error(f"OCR job {job_id}: could not mark failed: {e}")


async def run_worker(session_factory: async_sessionmaker[AsyncSession], stop: asyncio.Event) -> None:
    """Main loop: claim and process jobs one at a time until stop is set."""
    logger.info("OCR worker started")
    last_stale_check = 0.0
    loop = asyncio.get_running_loop()
    while not stop.is_set():
        # Clear before looking for work: a notify that lands while we're claiming
        # or processing then makes the wait below return immediately.
        _wake.clear()
        try:
            if loop.time() - last_stale_check >= settings.OCR_JOB_STALE_SECONDS / 2:
                await requeue_stale_jobs(session_factory)
                last_stale_check = loop.time()

            job_id = await claim_next_job(session_factory)
            if job_id is not None:
                await process_job(job_id, session_factory)
                continue
        except asyncio.CancelledError:
            raise
        except Exception as e:  # DB hiccup etc. — keep the worker alive
            logger.error(f"OCR worker loop error: {e}", exc_info=True)

        try:
            await asyncio.wait_for(_wake.wait(), timeout=settings.OCR_WORKER_POLL_SECONDS)
        except asyncio.TimeoutError:
            pass
    logger.info("OCR worker stopped")
