import uuid
import logging
from pathlib import Path

import aiofiles
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form, status
from fastapi.responses import FileResponse
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.config import get_settings
from app.database import get_db
from app.dependencies import get_current_user
from app.models.user import User
from app.models.document import Document
from app.models.ocr_job import OCRJob
from app.models.ocr_result import OCRResult
from app.schemas.ocr import OCRJobResponse, OCRResultResponse, OCRResultUpdate
from app.services.balance_check import check_running_balance
from app.services.ocr_service import get_total_pages, export_to_excel, detect_bank_from_pdf
from app.tasks.ocr_worker import notify_new_job

logger = logging.getLogger(__name__)
settings = get_settings()
router = APIRouter(prefix="/ocr", tags=["OCR Scanner"])


ALLOWED_AI_MODELS = {"claude", "openai"}


@router.post("/scan", response_model=OCRJobResponse, status_code=status.HTTP_202_ACCEPTED)
async def scan_document(
    file: UploadFile = File(...),
    bank_name: str | None = Form(None),
    period_year: int | None = Form(None),
    ai_model: str = Form("claude"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Upload a PDF bank statement and queue it for extraction.

    Returns immediately with a job in status "queued". The background worker
    (app.tasks.ocr_worker) processes it; poll GET /ocr/jobs/{id} for progress.
    """
    if file.content_type != "application/pdf":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Hanya file PDF yang diperbolehkan.",
        )
    if ai_model not in ALLOWED_AI_MODELS:
        ai_model = "claude"
    if period_year is not None and not (2000 <= period_year <= 2100):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Tahun periode harus 4 digit, misalnya 2026.",
        )

    content = await file.read()
    max_size = settings.MAX_UPLOAD_SIZE_MB * 1024 * 1024
    if len(content) > max_size:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"File terlalu besar. Maksimum: {settings.MAX_UPLOAD_SIZE_MB}MB",
        )

    # Save file
    user_dir = Path(settings.UPLOAD_DIR) / str(current_user.id) / "ocr"
    user_dir.mkdir(parents=True, exist_ok=True)
    saved_name = f"{uuid.uuid4()}.pdf"
    file_path = user_dir / saved_name

    async with aiofiles.open(file_path, "wb") as f:
        await f.write(content)

    # Cheap checks up front so a broken PDF fails now, not minutes later in the queue
    try:
        total_pages = await _run_in_thread(get_total_pages, str(file_path))
    except Exception:
        file_path.unlink(missing_ok=True)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="File PDF tidak bisa dibuka. Pastikan file tidak rusak atau terkunci password.",
        )
    if total_pages == 0:
        file_path.unlink(missing_ok=True)
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="File PDF tidak memiliki halaman.")

    if not bank_name:
        try:
            detected = await _run_in_thread(detect_bank_from_pdf, str(file_path))
        except Exception:
            detected = None
        bank_name = detected or "other"

    document = Document(
        user_id=current_user.id,
        file_name=file.filename or saved_name,
        file_path=str(file_path),
        file_size=len(content),
        mime_type="application/pdf",
        doc_type="rekening_koran",
    )
    db.add(document)
    await db.flush()

    ocr_job = OCRJob(
        user_id=current_user.id,
        document_id=document.id,
        bank_name=bank_name,
        period_year=period_year,
        ai_model=ai_model,
        status="queued",
        total_pages=total_pages,
        processed_pages=0,
    )
    db.add(ocr_job)
    # Commit before waking the worker, otherwise it may look before the row is visible
    await db.commit()
    notify_new_job()
    return _job_response(ocr_job, document.file_name, 0)


async def _run_in_thread(fn, *args):
    import asyncio
    return await asyncio.to_thread(fn, *args)


def _job_query(user_id: uuid.UUID):
    counts = (
        select(OCRResult.ocr_job_id, func.count(OCRResult.id).label("n"))
        .group_by(OCRResult.ocr_job_id)
        .subquery()
    )
    return (
        select(OCRJob, Document.file_name, func.coalesce(counts.c.n, 0))
        .join(Document, OCRJob.document_id == Document.id)
        .outerjoin(counts, counts.c.ocr_job_id == OCRJob.id)
        .where(OCRJob.user_id == user_id)
    )


def _job_response(job: OCRJob, file_name: str | None, result_count: int) -> OCRJobResponse:
    return OCRJobResponse.model_validate(job).model_copy(
        update={"file_name": file_name, "result_count": int(result_count or 0)}
    )


@router.get("/jobs", response_model=list[OCRJobResponse])
async def list_ocr_jobs(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """List all OCR jobs for the current user, with file name and row count."""
    rows = await db.execute(_job_query(current_user.id).order_by(OCRJob.created_at.desc()))
    return [_job_response(job, name, n) for job, name, n in rows.all()]


@router.get("/jobs/{job_id}", response_model=OCRJobResponse)
async def get_ocr_job(
    job_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Get OCR job details."""
    row = (await db.execute(_job_query(current_user.id).where(OCRJob.id == job_id))).first()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Job not found")
    return _job_response(*row)


@router.get("/jobs/{job_id}/results", response_model=list[OCRResultResponse])
async def get_ocr_results(
    job_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Get OCR extraction results for a job."""
    # Verify job belongs to user
    job_result = await db.execute(
        select(OCRJob).where(OCRJob.id == job_id, OCRJob.user_id == current_user.id)
    )
    if not job_result.scalar_one_or_none():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Job not found")

    result = await db.execute(
        select(OCRResult)
        .where(OCRResult.ocr_job_id == job_id)
        .order_by(OCRResult.row_number)
    )
    return result.scalars().all()


@router.patch("/results/{result_id}", response_model=OCRResultResponse)
async def update_ocr_result(
    result_id: uuid.UUID,
    data: OCRResultUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Update/correct an OCR result row."""
    result = await db.execute(
        select(OCRResult)
        .join(OCRJob, OCRResult.ocr_job_id == OCRJob.id)
        .where(OCRResult.id == result_id, OCRJob.user_id == current_user.id)
    )
    ocr_result = result.scalar_one_or_none()
    if not ocr_result:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Result not found")

    # model_fields_set lets the client clear a field (e.g. a misread debit) by sending null
    for field in data.model_fields_set:
        setattr(ocr_result, field, getattr(data, field))
    ocr_result.is_corrected = True
    ocr_result.source = "manual"
    await db.flush()

    # A corrected amount changes the expected saldo of every later row: recheck the job
    rows = (
        await db.execute(
            select(OCRResult)
            .where(OCRResult.ocr_job_id == ocr_result.ocr_job_id)
            .order_by(OCRResult.row_number)
        )
    ).scalars().all()
    for row, ok in zip(rows, check_running_balance(rows, settings.OCR_BALANCE_TOLERANCE)):
        row.balance_ok = ok
    await db.flush()

    return ocr_result


@router.get("/jobs/{job_id}/export")
async def export_ocr_to_excel(
    job_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Export OCR results to Excel. Auth via the Authorization header (fetched as a blob)."""
    user = current_user

    # Get job
    job_result = await db.execute(
        select(OCRJob).where(OCRJob.id == job_id, OCRJob.user_id == user.id)
    )
    job = job_result.scalar_one_or_none()
    if not job:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Job not found")

    if job.status != "completed":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Job belum selesai diproses.",
        )

    # Get results
    result = await db.execute(
        select(OCRResult)
        .where(OCRResult.ocr_job_id == job_id)
        .order_by(OCRResult.row_number)
    )
    results = result.scalars().all()

    if not results:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Tidak ada data untuk diekspor.",
        )

    # Convert to dict list
    rows = [
        {
            "tanggal": r.tanggal,
            "keterangan": r.keterangan,
            "debit": r.debit,
            "kredit": r.kredit,
            "saldo": r.saldo,
        }
        for r in results
    ]

    # Export - sanitize bank_name to prevent path traversal
    import re
    safe_bank = re.sub(r'[^a-zA-Z0-9_-]', '', job.bank_name or 'bank')
    export_dir = Path(settings.EXPORT_DIR) / str(user.id)
    export_dir.mkdir(parents=True, exist_ok=True)
    export_path = str(export_dir / f"rekening_koran_{safe_bank}_{job_id}.xlsx")

    await _run_in_thread(export_to_excel, rows, export_path, job.bank_name)

    return FileResponse(
        export_path,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        filename=f"Rekening_Koran_{(job.bank_name or 'Bank').upper()}.xlsx",
    )


@router.delete("/jobs/{job_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_ocr_job(
    job_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Delete an OCR job and its results."""
    result = await db.execute(
        select(OCRJob).where(OCRJob.id == job_id, OCRJob.user_id == current_user.id)
    )
    job = result.scalar_one_or_none()
    if not job:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Job not found")
    await db.delete(job)
