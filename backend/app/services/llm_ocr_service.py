"""Cloud LLM structuring for bank statement pages the deterministic parser could not validate."""

import asyncio
import json
import logging
import re
from collections.abc import Awaitable, Callable
from datetime import date
from decimal import Decimal, InvalidOperation

import pdfplumber
import anthropic
import openai

from app.config import get_settings

logger = logging.getLogger(__name__)
settings = get_settings()

# Chunking config
CHUNK_SIZE_PAGES = 3       # Pages per LLM call — kept small so a dense statement's
                           # JSON output doesn't blow past MAX_OUTPUT_TOKENS and get truncated
MAX_CHARS_PER_CHUNK = 24_000  # ~6000 tokens input per chunk — generous headroom to avoid mid-row truncation
MAX_PARALLEL_CALLS = 3    # Max concurrent LLM calls (rate-limit safe)
MAX_OUTPUT_TOKENS = 8192  # Output budget per chunk. A chunk with many dense transactions
                           # easily needs >4096 tokens of JSON; a truncated response fails to
                           # parse and silently drops every row in that chunk (not just the last).

# Whole-document quality thresholds (cloud_first policy: LLM result vs parser fallback)
QUALITY_FILL_RATE = 0.60  # 60% of rows must have date + amount
QUALITY_MIN_ROWS = 10     # At least 10 rows for a valid statement


def check_extraction_quality(results: list[dict]) -> tuple[float, int]:
    """
    Return (fill_rate, total_rows).
    fill_rate = fraction of rows that have both tanggal AND (debit OR kredit OR saldo).
    """
    if not results:
        return 0.0, 0
    good = sum(
        1 for r in results
        if r.get("tanggal") and (r.get("debit") or r.get("kredit") or r.get("saldo"))
    )
    return good / len(results), len(results)


def _extract_pages_text(file_path: str) -> list[str]:
    """Extract raw text string from each PDF page (sync, call via to_thread)."""
    pages = []
    with pdfplumber.open(file_path) as pdf:
        for page in pdf.pages:
            text = page.extract_text() or ""
            pages.append(text)
    return pages


def _parse_date_str(s) -> date | None:
    """Parse LLM date output ('DD/MM/YYYY' or variants) to date object."""
    if not s:
        return None
    s = str(s).strip()
    m = re.match(r"(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})", s)
    if m:
        try:
            d, mo, y = int(m.group(1)), int(m.group(2)), int(m.group(3))
            if y < 100:
                y += 2000
            return date(y, mo, d)
        except ValueError:
            pass
    return None


def _to_decimal(val) -> Decimal | None:
    """Convert LLM number output to Decimal."""
    if val is None:
        return None
    try:
        d = Decimal(str(val))
        return d if d != 0 else None
    except (InvalidOperation, TypeError):
        return None


def _parse_llm_json(raw: str) -> list[dict]:
    """Extract JSON array from LLM response, handle markdown code blocks."""
    raw = re.sub(r"```(?:json)?", "", raw).strip().rstrip("`").strip()
    match = re.search(r"\[.*\]", raw, re.DOTALL)
    candidate = match.group() if match else raw
    try:
        return json.loads(candidate)
    except json.JSONDecodeError as e:
        logger.warning(f"LLM JSON decode error: {e} — attempting to salvage partial rows")
        return _salvage_truncated_json_array(raw)


def _salvage_truncated_json_array(raw: str) -> list[dict]:
    """Recover complete row objects from a JSON array that got cut off mid-response
    (e.g. hit the output token limit). Parses one top-level {...} object at a time
    and stops at the first one that's incomplete, instead of discarding every row
    in the chunk just because the last one was truncated.
    """
    start = raw.find("[")
    if start == -1:
        return []
    decoder = json.JSONDecoder()
    idx = start + 1
    n = len(raw)
    objects = []
    while idx < n:
        while idx < n and raw[idx] in " \t\n\r,":
            idx += 1
        if idx >= n or raw[idx] == "]":
            break
        try:
            obj, end = decoder.raw_decode(raw, idx)
        except json.JSONDecodeError:
            break
        objects.append(obj)
        idx = end
    if objects:
        logger.warning(f"Salvaged {len(objects)} complete row(s) from a truncated LLM response")
    return objects


def _convert_llm_rows(raw_rows: list, page_numbers: list[int] | None = None) -> list[dict]:
    """Convert raw LLM JSON rows to our internal dict format with proper types.

    page_numbers are the pages that were sent in this call; a row's "halaman" is
    trusted only if it is one of them, otherwise the row is put on the first page.
    """
    allowed = set(page_numbers or [])
    default_page = page_numbers[0] if page_numbers else None
    results = []
    for row in raw_rows:
        if not isinstance(row, dict):
            continue
        tanggal = _parse_date_str(row.get("tanggal"))
        keterangan = str(row.get("keterangan") or "").strip() or None
        debit = _to_decimal(row.get("debit"))
        kredit = _to_decimal(row.get("kredit"))
        saldo = _to_decimal(row.get("saldo"))

        if not any([tanggal, keterangan, debit, kredit, saldo]):
            continue

        page = default_page
        try:
            if int(row.get("halaman")) in allowed:
                page = int(row.get("halaman"))
        except (TypeError, ValueError):
            pass

        results.append({
            "row_number": len(results) + 1,
            "page_number": page,
            "tanggal": tanggal,
            "keterangan": keterangan,
            "debit": debit,
            "kredit": kredit,
            "saldo": saldo,
            "raw_text": json.dumps(row, ensure_ascii=False),
        })
    return results


def _build_prompt(text: str, bank_name: str | None, chunk_info: str, year: int | None = None) -> str:
    bank_label = (bank_name or "").upper() or "Unknown"
    year_hint = (
        f"- Tahun transaksi adalah {year}. Jika tanggal pada teks hanya berformat DD/MM tanpa tahun, "
        f"gunakan {year} sebagai tahunnya kecuali ada informasi periode lain yang jelas menyatakan sebaliknya.\n"
        if year
        else "- Jika tanggal pada teks hanya berformat DD/MM tanpa tahun, cari informasi periode "
        "laporan (biasanya di header halaman pertama) untuk menentukan tahunnya.\n"
    )
    return (
        f"Berikut adalah hasil ekstraksi teks dari rekening koran Bank {bank_label} ({chunk_info}).\n"
        "Teks mungkin tidak rapi karena proses ekstraksi PDF.\n\n"
        "TEKS:\n"
        "---\n"
        f"{text}\n"
        "---\n\n"
        "Strukturkan semua transaksi menjadi JSON array. Setiap objek memiliki field:\n"
        '- "tanggal": "DD/MM/YYYY" atau null\n'
        '- "keterangan": string deskripsi transaksi\n'
        '- "debit": number atau null (uang keluar)\n'
        '- "kredit": number atau null (uang masuk)\n'
        '- "saldo": number atau null (saldo akhir)\n'
        '- "halaman": nomor halaman sesuai penanda [Halaman N] tempat transaksi itu berada\n\n'
        "Aturan penting:\n"
        "- Angka sebagai number JavaScript (1500000 bukan \"1.500.000\")\n"
        "- Abaikan header, footer, nomor halaman, baris total/ringkasan\n"
        "- Gabungkan baris keterangan lanjutan ke transaksi sebelumnya\n"
        "- Koreksi tanggal jika format tidak standar\n"
        f"{year_hint}"
        "- Kembalikan HANYA JSON array, tanpa penjelasan apapun"
    )


async def _call_claude(prompt: str) -> str:
    client = anthropic.AsyncAnthropic(api_key=settings.ANTHROPIC_API_KEY)
    msg = await client.messages.create(
        model=settings.FAST_MODEL_CLAUDE,
        max_tokens=MAX_OUTPUT_TOKENS,
        messages=[{"role": "user", "content": prompt}],
    )
    return msg.content[0].text


async def _call_openai(prompt: str) -> str:
    client = openai.AsyncOpenAI(api_key=settings.OPENAI_API_KEY)
    resp = await client.chat.completions.create(
        model=settings.FAST_MODEL_OPENAI,
        max_tokens=MAX_OUTPUT_TOKENS,
        messages=[{"role": "user", "content": prompt}],
    )
    return resp.choices[0].message.content


async def _process_one_chunk(
    chunk_text: str,
    bank_name: str | None,
    chunk_info: str,
    ai_model: str,
    semaphore: asyncio.Semaphore,
    year: int | None = None,
    page_numbers: list[int] | None = None,
) -> list[dict] | None:
    """Send one text chunk to LLM, with automatic fallback to the other provider.

    Returns None when both providers fail, so callers can tell "the LLM found no
    transactions" ([]) apart from "the LLM could not be reached" (None).
    """
    async with semaphore:
        prompt = _build_prompt(chunk_text, bank_name, chunk_info, year)
        try:
            if ai_model == "claude":
                raw = await _call_claude(prompt)
            else:
                raw = await _call_openai(prompt)
            rows = _parse_llm_json(raw)
            if rows:
                return _convert_llm_rows(rows, page_numbers)
            raise ValueError("Empty or unparseable response")
        except Exception as e:
            logger.warning(f"Primary LLM failed ({chunk_info}): {e}. Trying fallback provider...")
            try:
                if ai_model == "claude":
                    raw = await _call_openai(prompt)
                else:
                    raw = await _call_claude(prompt)
                rows = _parse_llm_json(raw)
                return _convert_llm_rows(rows, page_numbers) if rows else []
            except Exception as e2:
                logger.error(f"Both LLM providers failed ({chunk_info}): {e2}")
                return None


def _chunk_pages(pages: list[tuple[int, str]], chunk_size: int) -> list[list[tuple[int, str]]]:
    """Group non-blank pages into runs of consecutive page numbers, at most chunk_size long."""
    chunks: list[list[tuple[int, str]]] = []
    for page_no, text in pages:
        if not text.strip():
            continue
        last = chunks[-1] if chunks else None
        if last and len(last) < chunk_size and last[-1][0] == page_no - 1:
            last.append((page_no, text))
        else:
            chunks.append([(page_no, text)])
    return chunks


def _chunk_text(chunk: list[tuple[int, str]]) -> str:
    combined = "\n\n--- Halaman Baru ---\n\n".join(f"[Halaman {n}]\n{text}" for n, text in chunk)
    if len(combined) > MAX_CHARS_PER_CHUNK:
        # Cut at the last line break before the limit so a transaction row
        # is never split mid-line (which would confuse or lose that row).
        cutoff = combined.rfind("\n", 0, MAX_CHARS_PER_CHUNK)
        combined = combined[:cutoff] if cutoff > 0 else combined[:MAX_CHARS_PER_CHUNK]
    return combined


async def structure_pages(
    pages: list[tuple[int, str]],
    bank_name: str | None = None,
    year: int | None = None,
    ai_model: str = "claude",
    on_progress: Callable[[int], Awaitable[None]] | None = None,
    chunk_size: int = CHUNK_SIZE_PAGES,
) -> list[tuple[list[int], list[dict] | None]]:
    """Structure the given (page_number, text) pages with the cloud LLM.

    Consecutive pages are sent together (up to chunk_size per call, at most
    MAX_PARALLEL_CALLS in flight). Returns one (page_numbers, rows) entry per
    call, in page order; rows is None if that call failed on both providers.
    Every row carries page_number. Blank pages are skipped.

    on_progress, if given, is awaited with the number of the given pages
    finished so far (blank pages count as finished immediately).
    """
    chunks = _chunk_pages(pages, chunk_size)
    pages_done = len(pages) - sum(len(c) for c in chunks)
    if not chunks:
        return []

    logger.info(f"LLM OCR: {len(chunks)} call(s) for {len(pages)} page(s), model={ai_model}")
    semaphore = asyncio.Semaphore(MAX_PARALLEL_CALLS)

    async def _run(chunk: list[tuple[int, str]]) -> list[dict] | None:
        nonlocal pages_done
        nums = [n for n, _ in chunk]
        info = f"halaman {nums[0]}" if len(nums) == 1 else f"halaman {nums[0]}–{nums[-1]}"
        try:
            return await _process_one_chunk(
                _chunk_text(chunk), bank_name, info, ai_model, semaphore, year, nums
            )
        finally:
            pages_done += len(chunk)
            if on_progress is not None:
                try:
                    await on_progress(pages_done)
                except Exception as e:  # progress reporting must never break extraction
                    logger.warning(f"OCR progress callback failed: {e}")

    results = await asyncio.gather(*(_run(c) for c in chunks), return_exceptions=True)
    out: list[tuple[list[int], list[dict] | None]] = []
    for chunk, res in zip(chunks, results):
        if isinstance(res, BaseException):
            logger.error(f"LLM chunk task raised: {res}")
            res = None
        out.append(([n for n, _ in chunk], res))
    return out


async def structure_with_llm(
    file_path: str,
    bank_name: str | None = None,
    year: int | None = None,
    ai_model: str = "claude",
    on_progress: Callable[[int], Awaitable[None]] | None = None,
) -> list[dict]:
    """Structure a whole bank statement PDF with the cloud LLM (cloud_first policy).

    Rows come back in statement order (page order, then the order the LLM
    returned them), which the running-balance check relies on.
    """
    pages_text = await asyncio.to_thread(_extract_pages_text, file_path)
    logger.info(f"LLM OCR: whole document, {len(pages_text)} pages, bank={bank_name}, model={ai_model}")
    chunks = await structure_pages(
        list(enumerate(pages_text, 1)), bank_name, year, ai_model, on_progress
    )
    all_rows = [row for _, rows in chunks for row in (rows or [])]
    for idx, row in enumerate(all_rows, 1):
        row["row_number"] = idx
    logger.info(f"LLM OCR: extracted {len(all_rows)} transactions from {len(pages_text)} pages")
    return all_rows


# ── Local tier (T1): Ollama, one page per call, compact pipe-separated output ──────────────────────

LOCAL_MAX_CHARS_PER_PAGE = 8_000  # ~3k tokens; prompt + output must fit LOCAL_LLM_NUM_CTX (6144)
LOCAL_MAX_OUTPUT_TOKENS = 2_048   # ~60 rows, more than a dense statement page holds

_LOCAL_SYSTEM = (
    "Kamu mengekstrak transaksi dari teks rekening koran bank Indonesia. "
    "Jawab hanya dengan baris data, tanpa penjelasan."
)

# One worked example: small local models follow a demonstration far better than a
# format description (without it Qwen 7B wrote "<TAB>" literally and shuffled columns).
_LOCAL_EXAMPLE_IN = """TANGGAL KETERANGAN MUTASI SALDO
SALDO AWAL 5.000.000,00
15/03 SETORAN TUNAI 2.000.000,00 7.000.000,00
16/03 TRSF E-BANKING DB 0316/FTFVA 500.000,00 DB 6.500.000,00
KE BUDI SANTOSO
17/03 BIAYA ADM 15.000,00 DB 6.485.000,00"""
_LOCAL_EXAMPLE_OUT = """15/03/2025 | SETORAN TUNAI | | 2000000.00 | 7000000.00
16/03/2025 | TRSF E-BANKING DB 0316/FTFVA KE BUDI SANTOSO | 500000.00 | | 6500000.00
17/03/2025 | BIAYA ADM | 15000.00 | | 6485000.00"""


def _build_local_prompt(text: str, bank_name: str | None, page_no: int, year: int | None) -> str:
    year_rule = (
        f"- Tahun transaksi {year}; tanggal tanpa tahun diberi tahun {year}.\n" if year
        else "- Tanggal tanpa tahun diberi tahun dari periode laporan.\n"
    )
    return (
        "Ubah teks rekening koran menjadi baris data dengan format:\n"
        "TANGGAL | KETERANGAN | DEBIT | KREDIT | SALDO\n\n"
        "Aturan:\n"
        "- TANGGAL ditulis DD/MM/YYYY, sama persis dengan hari dan bulan di teks.\n"
        "- DEBIT = uang keluar (bertanda DB, atau saldo turun). "
        "KREDIT = uang masuk (bertanda CR, atau saldo naik). Isi salah satu saja.\n"
        "- Angka tanpa pemisah ribuan, titik untuk desimal. Kolom kosong dibiarkan kosong.\n"
        "- Baris keterangan lanjutan (tanpa tanggal dan angka) digabung ke transaksi di atasnya.\n"
        "- Lewati judul kolom, SALDO AWAL, SALDO AKHIR, total, dan teks header/footer.\n"
        f"{year_rule}\n"
        "Contoh (tahun 2025):\n"
        f"TEKS:\n{_LOCAL_EXAMPLE_IN}\n"
        f"HASIL:\n{_LOCAL_EXAMPLE_OUT}\n\n"
        f"Sekarang halaman {page_no} rekening Bank {(bank_name or '').upper() or 'tidak diketahui'}:\n"
        f"TEKS:\n{text[:LOCAL_MAX_CHARS_PER_PAGE]}\n"
        "HASIL:\n"
    )


def _parse_local_rows(raw: str, page_no: int) -> list[dict]:
    """Parse "tanggal | keterangan | debit | kredit | saldo" lines. Lines that don't
    look like a transaction are dropped, so a reply that was cut off still yields
    every complete line before the cut. Tabs are accepted as separators too."""
    from app.services.ocr_service import _parse_amount  # lazy: ocr_service imports this module lazily too

    rows: list[dict] = []
    for line in raw.replace("```", "").splitlines():
        sep = "|" if "|" in line else "\t"
        cells = [c.strip() for c in line.strip().strip("|").split(sep)]
        if len(cells) < 5:
            continue
        # A "|" inside the description shifts columns: date first, last three are amounts
        tanggal = _parse_date_str(cells[0])
        if not tanggal:
            continue  # header echo, chatter, or a truncated last line
        keterangan = " ".join(c for c in cells[1:-3] if c) or None
        debit, kredit, saldo = (_parse_amount(c) if c else None for c in cells[-3:])
        if debit is None and kredit is None and saldo is None:
            continue
        rows.append({
            "row_number": len(rows) + 1,
            "page_number": page_no,
            "tanggal": tanggal,
            "keterangan": keterangan,
            "debit": abs(debit) if debit is not None else None,
            "kredit": abs(kredit) if kredit is not None else None,
            "saldo": saldo,
            "raw_text": line,
        })
    return rows


async def structure_local_page(
    page_no: int,
    text: str,
    bank_name: str | None = None,
    year: int | None = None,
) -> list[dict]:
    """Structure one page with the local LLM. Raises local_llm.LocalLLMError if
    the server is unreachable or times out (callers stop using the local tier)."""
    from app.services import local_llm

    raw = await local_llm.generate(
        _build_local_prompt(text, bank_name, page_no, year),
        system=_LOCAL_SYSTEM,
        max_tokens=LOCAL_MAX_OUTPUT_TOKENS,
    )
    rows = _parse_local_rows(raw, page_no)
    logger.info(f"Local LLM: page {page_no} → {len(rows)} rows")
    return rows
