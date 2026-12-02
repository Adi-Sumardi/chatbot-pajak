"""Bank statement extraction: deterministic pdfplumber parser per page, cloud LLM for pages it can't validate."""

import asyncio
import logging
import re
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path

import pdfplumber
import openpyxl
from openpyxl.styles import Font, Alignment, Border, Side, PatternFill

from app.config import get_settings
from app.services.balance_check import OPENING_BALANCE, check_running_balance

logger = logging.getLogger(__name__)
settings = get_settings()

BANK_DETECTION_PATTERNS = {
    "bca": ["bank central asia", "bca", "pt bank central asia", "kcu bca", "cabang bca"],
    "mandiri": ["bank mandiri", "pt bank mandiri", "mandiri", "livin' by mandiri"],
    "bri": ["bank rakyat indonesia", "bri", "pt bank rakyat indonesia", "britama", "simpedes"],
    "bni": ["bank negara indonesia", "bni", "pt bank negara indonesia", "bni taplus"],
    "cimb": ["cimb niaga", "pt bank cimb niaga", "cimb"],
    "bsi": ["bank syariah indonesia", "bsi", "pt bank syariah indonesia"],
    "danamon": ["bank danamon", "danamon", "pt bank danamon"],
    "permata": ["bank permata", "permata", "pt bank permata"],
    "ocbc": ["ocbc nisp", "ocbc", "pt bank ocbc nisp"],
    "mega": ["bank mega", "mega", "pt bank mega"],
}

# Bank-specific table extraction settings for pdfplumber
BANK_TABLE_SETTINGS = {
    "bca": {
        "vertical_strategy": "text",
        "horizontal_strategy": "text",
        "snap_x_tolerance": 5,
        "snap_y_tolerance": 5,
        "join_x_tolerance": 5,
        "join_y_tolerance": 5,
        "min_words_vertical": 2,
        "min_words_horizontal": 1,
        "text_x_tolerance": 3,
        "text_y_tolerance": 3,
    },
    "mandiri": {
        "vertical_strategy": "text",
        "horizontal_strategy": "text",
        "snap_x_tolerance": 5,
        "snap_y_tolerance": 5,
        "join_x_tolerance": 5,
        "join_y_tolerance": 5,
        "min_words_vertical": 2,
        "min_words_horizontal": 1,
        "text_x_tolerance": 3,
        "text_y_tolerance": 3,
    },
    "default": {
        "vertical_strategy": "text",
        "horizontal_strategy": "text",
        "snap_x_tolerance": 5,
        "snap_y_tolerance": 5,
        "join_x_tolerance": 8,
        "join_y_tolerance": 5,
        "min_words_vertical": 2,
        "min_words_horizontal": 1,
        "text_x_tolerance": 3,
        "text_y_tolerance": 3,
    },
}

# Indonesian month names for date parsing
BULAN_MAP = {
    "jan": 1, "januari": 1, "feb": 2, "februari": 2, "mar": 3, "maret": 3,
    "apr": 4, "april": 4, "mei": 5, "may": 5, "jun": 6, "juni": 6,
    "jul": 7, "juli": 7, "agu": 8, "agustus": 8, "aug": 8,
    "sep": 9, "september": 9, "okt": 10, "oktober": 10, "oct": 10,
    "nov": 11, "november": 11, "des": 12, "desember": 12, "dec": 12,
}


def detect_bank_from_pdf(file_path: str) -> str | None:
    """Auto-detect bank name from PDF text content."""
    try:
        with pdfplumber.open(file_path) as pdf:
            text = ""
            for page in pdf.pages[:2]:
                page_text = page.extract_text()
                if page_text:
                    text += page_text.lower() + "\n"

            if not text:
                return None

            for bank_key, patterns in BANK_DETECTION_PATTERNS.items():
                for pattern in patterns:
                    if pattern in text:
                        return bank_key

        return None
    except Exception as e:
        logger.error(f"Bank detection error: {e}")
        return None


def _parse_amount(text: str | None) -> Decimal | None:
    """Parse Indonesian-format amount string to Decimal.

    Handles formats like:
    - 1.234.567,89  (dots=thousands, comma=decimal)
    - 1,234,567.89  (commas=thousands, dot=decimal)
    - 1234567.89
    - 1234567
    - (1.234,56) or -1.234,56  (negative/debit)
    - Rp 1.234.567
    - DB 1.234.567 / CR 1.234.567
    """
    if not text:
        return None

    cleaned = text.strip()

    # Skip empty / placeholder values
    if cleaned in ("", "-", "--", "0", "0,00", "0.00", ".", ","):
        return None

    # Remove currency prefix/suffix
    cleaned = re.sub(r"(?i)^(rp\.?\s*|idr\s*)", "", cleaned)
    cleaned = re.sub(r"(?i)\s*(db|cr|dr)\.?\s*$", "", cleaned)
    cleaned = re.sub(r"(?i)^(db|cr|dr)\.?\s*", "", cleaned)

    # Check for negative indicators: parentheses or leading minus
    is_negative = False
    if cleaned.startswith("(") and cleaned.endswith(")"):
        is_negative = True
        cleaned = cleaned[1:-1].strip()
    elif cleaned.startswith("-"):
        is_negative = True
        cleaned = cleaned[1:].strip()

    # Remove spaces
    cleaned = cleaned.replace(" ", "")

    # Determine format: Indonesian (1.234,56) vs English (1,234.56)
    last_dot = cleaned.rfind(".")
    last_comma = cleaned.rfind(",")

    if last_dot > -1 and last_comma > -1:
        if last_comma > last_dot:
            # Format: 1.234.567,89 (Indonesian) - dot=thousand, comma=decimal
            cleaned = cleaned.replace(".", "").replace(",", ".")
        else:
            # Format: 1,234,567.89 (English) - comma=thousand, dot=decimal
            cleaned = cleaned.replace(",", "")
    elif last_comma > -1:
        # Only commas: could be 1,234,567 (thousands) or 1234,56 (decimal)
        parts = cleaned.split(",")
        if len(parts) == 2 and len(parts[-1]) <= 2:
            # Likely decimal: 1234,56
            cleaned = cleaned.replace(",", ".")
        else:
            # Likely thousands: 1,234,567
            cleaned = cleaned.replace(",", "")
    elif last_dot > -1:
        # Only dots: could be 1.234.567 (thousands) or 1234.56 (decimal)
        parts = cleaned.split(".")
        if len(parts) > 2:
            # Multiple dots = thousand separators: 1.234.567
            cleaned = cleaned.replace(".", "")
        elif len(parts) == 2 and len(parts[-1]) == 3 and len(parts[0]) <= 3:
            # Ambiguous but likely thousands for amounts like 100.000
            cleaned = cleaned.replace(".", "")
        # else: single dot with 1-2 decimals, keep as is

    # Remove any remaining non-numeric chars except dot
    cleaned = re.sub(r"[^\d.]", "", cleaned)

    if not cleaned or cleaned == ".":
        return None

    try:
        val = Decimal(cleaned)
        return -val if is_negative else val
    except (InvalidOperation, ValueError):
        return None


def _parse_date(text: str | None, year: int | None = None) -> date | None:
    """Try parsing common Indonesian bank date formats."""
    if not text or not text.strip():
        return None
    text = text.strip()

    # Remove extra whitespace
    text = re.sub(r"\s+", " ", text)

    # Pattern: DD/MM/YYYY or DD-MM-YYYY or DD.MM.YYYY
    m = re.match(r"(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})", text)
    if m:
        try:
            return date(int(m.group(3)), int(m.group(2)), int(m.group(1)))
        except ValueError:
            pass

    # Pattern: DD/MM/YY
    m = re.match(r"(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2})(?:\D|$)", text)
    if m:
        try:
            yr = int(m.group(3))
            yr = yr + 2000 if yr < 100 else yr
            return date(yr, int(m.group(2)), int(m.group(1)))
        except ValueError:
            pass

    # Pattern: DD MMM YYYY or DD-MMM-YYYY (e.g. "15 Jan 2024", "15-Jan-2024")
    m = re.match(r"(\d{1,2})[\s\-.]([A-Za-z]{3,9})[\s\-.]?(\d{2,4})?", text)
    if m:
        try:
            day = int(m.group(1))
            month_str = m.group(2).lower()
            month = BULAN_MAP.get(month_str)
            if month:
                yr = int(m.group(3)) if m.group(3) else (year or datetime.now().year)
                if yr < 100:
                    yr += 2000
                return date(yr, month, day)
        except (ValueError, TypeError):
            pass

    # Pattern: DD/MM (no year)
    m = re.match(r"(\d{1,2})[/\-.](\d{1,2})(?:\D|$)", text)
    if m:
        try:
            day, month = int(m.group(1)), int(m.group(2))
            yr = year or datetime.now().year
            return date(yr, month, day)
        except ValueError:
            pass

    # Pattern: DDMM (4 digits, used by some banks like BCA)
    m = re.match(r"^(\d{4})$", text)
    if m:
        try:
            day, month = int(text[:2]), int(text[2:])
            if 1 <= day <= 31 and 1 <= month <= 12:
                yr = year or datetime.now().year
                return date(yr, month, day)
        except ValueError:
            pass

    return None


def extract_tables_from_pdf(
    file_path: str,
    bank_name: str | None = None,
) -> list[list[list[str | None]]]:
    """Extract all tables from a PDF using pdfplumber with optimized settings."""
    all_tables = []
    table_settings = BANK_TABLE_SETTINGS.get(bank_name or "", BANK_TABLE_SETTINGS["default"])
    with pdfplumber.open(file_path) as pdf:
        for page in pdf.pages:
            all_tables.extend(_extract_page_tables(page, table_settings))
    return all_tables


def _extract_page_tables(page, table_settings: dict) -> list[list[list[str | None]]]:
    """Extract and clean the tables on one pdfplumber page."""
    # Try with explicit lines/edges first (works better for lined tables)
    tables = page.extract_tables(
        table_settings={
            "vertical_strategy": "lines",
            "horizontal_strategy": "lines",
        }
    )

    # If no tables found with lines strategy, try text-based
    if not tables:
        tables = page.extract_tables(table_settings=table_settings)

    # If still no tables, try explicit strategy
    if not tables:
        tables = page.extract_tables(
            table_settings={
                "vertical_strategy": "text",
                "horizontal_strategy": "lines_strict",
                "snap_x_tolerance": 10,
                "text_x_tolerance": 5,
            }
        )

    cleaned_tables = []
    for table in tables:
        if table and len(table) > 1:
            # Clean up cells: strip whitespace, normalize
            cleaned_table = []
            for row in table:
                cleaned_row = []
                for cell in row:
                    if cell is not None:
                        # Replace multiple spaces/newlines with single space
                        cell = re.sub(r"\s+", " ", str(cell)).strip()
                        if not cell:
                            cell = None
                    cleaned_row.append(cell)
                cleaned_table.append(cleaned_row)
            cleaned_tables.append(cleaned_table)

    logger.debug(f"Page {page.page_number}: found {len(cleaned_tables)} tables")
    return cleaned_tables


def _detect_columns(header_row: list[str | None]) -> dict[str, int]:
    """Detect column indices from header row."""
    mapping = {}
    if not header_row:
        return mapping

    for i, cell in enumerate(header_row):
        if not cell:
            continue
        cell_lower = cell.strip().lower()

        # Date columns
        if any(k in cell_lower for k in ("tanggal", "tgl", "date", "valuta", "posting")):
            if "tanggal" not in mapping:
                mapping["tanggal"] = i
        # Description columns
        elif any(k in cell_lower for k in (
            "keterangan", "uraian", "deskripsi", "description", "remark",
            "transaksi", "transaction", "berita", "narrative"
        )):
            mapping["keterangan"] = i
        # Debit columns
        elif any(k in cell_lower for k in ("debet", "debit", "db", "withdrawal", "penarikan", "keluar")):
            mapping["debit"] = i
        # Credit columns
        elif any(k in cell_lower for k in ("kredit", "credit", "cr", "deposit", "setoran", "masuk")):
            mapping["kredit"] = i
        # Balance columns
        elif any(k in cell_lower for k in ("saldo", "balance")):
            mapping["saldo"] = i
        # Combined amount column
        elif any(k in cell_lower for k in ("mutasi", "amount", "jumlah", "nominal")):
            if "debit" not in mapping:
                mapping["debit"] = i
        # No/Nomor column - skip
        elif any(k in cell_lower for k in ("no", "nomor", "no.")):
            pass

    return mapping


def _is_header_or_noise(row: list[str | None], col_map: dict[str, int]) -> bool:
    """Check if a row is a repeated header, footer, or noise."""
    raw = " ".join(str(c or "").lower() for c in row)

    # Skip repeated headers
    header_keywords = [
        "tanggal", "keterangan", "debit", "kredit", "saldo", "balance",
        "date", "description", "withdrawal", "deposit",
    ]
    header_count = sum(1 for kw in header_keywords if kw in raw)
    if header_count >= 3:
        return True

    # Skip totals and summary rows
    skip_patterns = [
        r"\btotal\b", r"\bsubtotal\b", r"\bjumlah\b", r"\bsaldo awal\b",
        r"\bsaldo akhir\b", r"\bopening balance\b", r"\bclosing balance\b",
        r"\bpage\s+\d+", r"\bhalaman\s+\d+", r"\bcontinued\b", r"\bbersambung\b",
        r"\bpindahan\b",
        # End-of-statement summaries, e.g. BCA "MUTASI CR : 12.000.000,00  15"
        r"\bmutasi\s+(cr|db|dr|debet|debit|kredit|credit)\b", r"\bsaldo\s+(rata|minimum|minimal)",
    ]
    for pattern in skip_patterns:
        if re.search(pattern, raw):
            return True

    return False


def _is_amount_cell(text: str | None) -> bool:
    """Check if text looks like a monetary amount."""
    if not text:
        return False
    cleaned = re.sub(r"[^\d.,\-() ]", "", text.strip())
    return bool(re.search(r"\d", cleaned))


def parse_bank_statement(
    tables: list[list[list[str | None]]],
    bank_name: str | None = None,
    year: int | None = None,
    carry: dict | None = None,
) -> list[dict]:
    """Parse extracted tables into structured transaction rows.

    carry, if given, remembers the last detected header across calls, so a table
    on a later page without its own header row (common: the header is printed on
    page 1 only) reuses that column mapping when the column count matches,
    instead of guessing from the column count alone.
    """
    results = []
    row_num = 0

    for table in tables:
        if not table or len(table) < 2:
            continue
        ncols = max((len(r) for r in table if r), default=0)

        # Try to detect header from first few rows
        col_map = {}
        start_row = 0
        for check_row in range(min(3, len(table))):
            col_map = _detect_columns(table[check_row])
            if len(col_map) >= 3:  # Need at least 3 columns detected
                start_row = check_row + 1
                if carry is not None:
                    carry["col_map"], carry["ncols"] = dict(col_map), ncols
                break

        if len(col_map) < 3 and carry and carry.get("ncols") == ncols:
            col_map = dict(carry["col_map"])
            start_row = 0  # repeated header-like rows are dropped by _is_header_or_noise

        # If no header detected, try guessing from column count
        if len(col_map) < 3:
            if ncols >= 6:
                # Possibly: No | Tanggal | Keterangan | Debit | Kredit | Saldo
                col_map = {"tanggal": 1, "keterangan": 2, "debit": 3, "kredit": 4, "saldo": 5}
            elif ncols >= 5:
                col_map = {"tanggal": 0, "keterangan": 1, "debit": 2, "kredit": 3, "saldo": 4}
            elif ncols >= 4:
                col_map = {"tanggal": 0, "keterangan": 1, "debit": 2, "kredit": 3}
            elif ncols >= 3:
                col_map = {"tanggal": 0, "keterangan": 1, "debit": 2}
            start_row = 0

            # Try to find where actual data starts (skip header-like rows)
            for i in range(min(5, len(table))):
                row = table[i]
                if not row:
                    continue
                first_cell = str(row[0] or "").strip() if row else ""
                # If first cell looks like a date or number, data starts here
                if re.match(r"\d{1,2}[/\-.]", first_cell) or re.match(r"^\d{1,4}$", first_cell):
                    start_row = i
                    break
                # Check if this row has numeric values (likely data)
                numeric_count = sum(1 for c in row if c and re.search(r"\d{3,}", str(c)))
                if numeric_count >= 2:
                    start_row = i
                    break

        prev_keterangan = None
        for row in table[start_row:]:
            if not row or all(not cell or not str(cell).strip() for cell in row):
                continue

            # Skip headers/noise/totals
            if _is_header_or_noise(row, col_map):
                continue

            raw_text = " | ".join(str(c or "") for c in row)

            # Extract values using column mapping
            def _get(key: str) -> str | None:
                idx = col_map.get(key)
                if idx is not None and idx < len(row):
                    val = row[idx]
                    return str(val).strip() if val else None
                return None

            tanggal_str = _get("tanggal")
            keterangan = _get("keterangan")
            debit_str = _get("debit")
            kredit_str = _get("kredit")
            saldo_str = _get("saldo")

            tanggal = _parse_date(tanggal_str, year)
            debit = _parse_amount(debit_str)
            kredit = _parse_amount(kredit_str)
            saldo = _parse_amount(saldo_str)

            # Handle continuation rows (no date, just extra description text)
            if not tanggal and not debit and not kredit and not saldo and keterangan:
                # This is likely a continuation of the previous row's description
                if results and prev_keterangan is not None:
                    results[-1]["keterangan"] = (results[-1]["keterangan"] or "") + " " + keterangan.strip()
                    results[-1]["raw_text"] += " | " + raw_text
                continue

            # Skip rows with no useful data at all
            if not tanggal and not debit and not kredit and not saldo and not keterangan:
                continue

            # Skip sub-header labels
            if keterangan:
                ket_lower = keterangan.strip().lower()
                if ket_lower in (
                    "keterangan", "uraian", "description", "total",
                    "tanggal", "date", "saldo", "balance",
                ):
                    continue

            row_num += 1
            results.append({
                "row_number": row_num,
                "tanggal": tanggal,
                "keterangan": keterangan.strip() if keterangan else None,
                "debit": debit,
                "kredit": kredit,
                "saldo": saldo,
                "raw_text": raw_text,
            })
            prev_keterangan = keterangan

    return results


_TX_LINE = re.compile(
    r"(\d{1,2}[/\-.]?\d{1,2}(?:[/\-.]?\d{2,4})?)"  # date
    r"\s+"
    r"(.+?)"  # description (non-greedy)
    r"\s+"
    r"([\d.,]+(?:\s*(?:DB|CR|Dr|Cr))?)"  # amount 1
    r"(?:\s+([\d.,]+(?:\s*(?:DB|CR|Dr|Cr))?))?"  # amount 2 (optional)
    r"(?:\s+([\d.,]+))?"  # amount 3 / saldo (optional)
)
_MARKER = re.compile(r"(?i)\s*(db|cr|dr)")


def _parse_text_lines(text: str, year: int | None = None) -> list[dict]:
    """Parse transactions from one page's raw text, one line per transaction."""
    results = []
    for line in text.split("\n"):
        line = line.strip()
        if not line:
            continue

        m = _TX_LINE.match(line)
        if not m:
            continue

        tanggal = _parse_date(m.group(1), year)
        if not tanggal:
            continue

        keterangan = m.group(2).strip()
        amt1_raw, amt2_raw, amt3_raw = m.group(3), m.group(4), m.group(5)

        debit = None
        kredit = None
        saldo = None

        is_db = bool(re.search(r"(?i)db|dr", amt1_raw))
        is_cr = bool(re.search(r"(?i)cr", amt1_raw))
        amt1 = _parse_amount(_MARKER.sub("", amt1_raw))

        if amt2_raw and not amt3_raw and (is_db or is_cr):
            # "1.000.000 DB 5.000.000": a marked mutation followed by the balance
            if is_db:
                debit = amt1
            else:
                kredit = amt1
            saldo = _parse_amount(_MARKER.sub("", amt2_raw))
        elif amt2_raw:
            # Two amounts = debit and credit (a third one is the balance)
            debit = amt1
            kredit = _parse_amount(_MARKER.sub("", amt2_raw))
            if amt3_raw:
                saldo = _parse_amount(amt3_raw)
        else:
            # Single amount - check DB/CR marker
            if is_cr:
                kredit = amt1
            else:
                debit = amt1  # DB marker, or no marker: default to debit

        results.append({
            "row_number": len(results) + 1,
            "tanggal": tanggal,
            "keterangan": keterangan,
            "debit": debit,
            "kredit": kredit,
            "saldo": saldo,
            "raw_text": line,
        })

    return results


def _extract_text_fallback(
    file_path: str,
    bank_name: str | None = None,
    year: int | None = None,
) -> list[dict]:
    """Fallback: extract transactions from raw text when table extraction fails."""
    results: list[dict] = []
    with pdfplumber.open(file_path) as pdf:
        for page in pdf.pages:
            results.extend(_parse_text_lines(page.extract_text() or "", year))
    for idx, row in enumerate(results, 1):
        row["row_number"] = idx
    return results


# ── Layout parser: columns from header word positions (survives header-less pages) ──

_HEADER_FAMILIES = {
    "tanggal": ("tanggal", "tgl", "date", "posting"),
    "keterangan": (
        "keterangan", "uraian", "deskripsi", "description", "remark", "remarks",
        "transaksi", "transaction", "berita", "narrative", "details",
    ),
    "debit": ("debet", "debit", "db", "withdrawal", "withdrawals", "penarikan", "keluar"),
    "kredit": ("kredit", "credit", "cr", "deposit", "deposits", "setoran", "masuk"),
    "saldo": ("saldo", "balance"),
    "mutasi": ("mutasi", "amount", "jumlah", "nominal"),
}
_AMOUNT_COLUMNS = ("debit", "kredit", "saldo", "mutasi")
# Money only: thousands separators or exactly two decimals, so reference numbers
# like "123456789" in a description are never taken for an amount.
_AMOUNT_TOKEN = re.compile(
    r"^\(?[-+]?(?:\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?|\d+[.,]\d{2})\)?$"
    r"|^[-+]\d+$"  # signed whole rupiah ("-941" in BNI's NOMINAL column); the sign rules out ref numbers
)
_TIME_PREFIX = re.compile(r"^\d{1,2}[:.]\d{2}(?:[:.]\d{2})?\s*(?:WIB|WITA|WIT)?\s*", re.IGNORECASE)
_SPLIT_ROW_MAX_GAP = 16.0  # points between a date-only line and the amounts line of the same row
_MARKER_TOKEN = re.compile(r"^(?:db|cr|dr)\.?$", re.IGNORECASE)
_GLUED_MARKER = re.compile(r"^(.*\d)(DB|CR|DR)\.?$", re.IGNORECASE)
_LINE_Y_TOLERANCE = 3.0
_CONTINUATION_MAX_GAP = 25.0  # points between a transaction line and its wrapped description


@dataclass
class ColumnLayout:
    centers: dict[str, float]  # column name -> x center of its header word
    desc_left: float           # words left of this belong to the date column
    amount_left: float         # amount tokens must be centred right of this

    @classmethod
    def from_header(cls, centers: dict[str, float], lefts: dict[str, float]) -> "ColumnLayout":
        amount_cols = [centers[c] for c in _AMOUNT_COLUMNS if c in centers]
        first_amount = min(amount_cols)
        text_center = centers.get("keterangan", centers["tanggal"])
        desc_left = lefts.get("keterangan", centers["tanggal"] + 20)
        return cls(centers, desc_left - 2, (text_center + first_amount) / 2)


def _group_lines(words: list[dict]) -> list[list[dict]]:
    lines: list[list[dict]] = []
    for w in sorted(words, key=lambda w: (w["top"], w["x0"])):
        if lines and abs(w["top"] - lines[-1][0]["top"]) <= _LINE_Y_TOLERANCE:
            lines[-1].append(w)
        else:
            lines.append([w])
    for line in lines:
        line.sort(key=lambda w: w["x0"])
    return lines


def _find_header(lines: list[list[dict]]) -> tuple[ColumnLayout, int] | None:
    """Locate the column header line; returns the layout and the header's line index."""
    for i, line in enumerate(lines):
        centers: dict[str, float] = {}
        lefts: dict[str, float] = {}
        for w in line:
            token = re.sub(r"[^a-z]", "", w["text"].lower())
            for family, keywords in _HEADER_FAMILIES.items():
                if token in keywords and family not in centers:
                    centers[family] = (w["x0"] + w["x1"]) / 2
                    lefts[family] = w["x0"]
                    break
        has_amount = any(c in centers for c in ("debit", "kredit", "mutasi"))
        if "tanggal" in centers and "saldo" in centers and has_amount and len(centers) >= 3:
            return ColumnLayout.from_header(centers, lefts), i
    return None


_DESC_MARKERS = {"cr": "kredit", "kr": "kredit", "db": "debit"}  # "DR" often means "dari", so not used


def _leading_date(line: list[dict], layout: ColumnLayout, year: int | None):
    """Date from the first word, or the first two ("02 JAN"). Returns (date, n_words)."""
    if not line or line[0]["x0"] >= layout.desc_left:
        return None, 0
    first = line[0]["text"]
    if len(line) > 1 and re.fullmatch(r"\d{1,2}", first) and line[1]["text"][:3].lower() in BULAN_MAP:
        two = f"{first} {line[1]['text']}"
        if len(line) > 2 and re.fullmatch(r"\d{2,4}", line[2]["text"]):
            parsed = _parse_date(f"{two} {line[2]['text']}", year)
            if parsed:
                return parsed, 3
        parsed = _parse_date(two, year)
        if parsed:
            return parsed, 2
    parsed = _parse_date(first, year)
    return (parsed, 1) if parsed else (None, 0)


def _parse_layout_lines(
    lines: list[list[dict]], layout: ColumnLayout, year: int | None, carry: dict | None = None
) -> list[dict]:
    carry = carry if carry is not None else {}
    results: list[dict] = []
    amount_cols = {c: x for c, x in layout.centers.items() if c in _AMOUNT_COLUMNS}
    last_top: float | None = None
    last_date = None

    parsed_lines = []
    for line in lines:
        raw = " ".join(w["text"] for w in line)
        if OPENING_BALANCE.search(raw):
            parsed_lines.append(_opening_line(line, raw, layout, amount_cols, year))
            continue
        if _is_header_or_noise([raw], {}):
            parsed_lines.append(None)
            continue
        amounts: list[tuple[str, float, str | None]] = []
        used: set[int] = set()
        for j, w in enumerate(line):
            center = (w["x0"] + w["x1"]) / 2
            text = w["text"]
            glued = _GLUED_MARKER.match(text)  # "900,000.00DB" when the PDF spacing is tight
            if glued:
                text = glued.group(1)
            if center > layout.amount_left and _AMOUNT_TOKEN.match(text):
                marker = glued.group(2).lower() if glued else None
                if marker in ("db", "dr"):
                    carry["db_suffix"] = True
                if not marker and text[0] in "+-":
                    marker = "cr" if text[0] == "+" else "db"  # signed NOMINAL column (BNI)
                if not marker and j + 1 < len(line) and _MARKER_TOKEN.match(line[j + 1]["text"]):
                    marker = line[j + 1]["text"].lower().rstrip(".")
                    used.add(j + 1)
                    if marker in ("db", "dr"):
                        carry["db_suffix"] = True  # statement marks debits after the amount (BCA)
                amounts.append((text, center, marker))
                used.add(j)
        parsed_lines.append((line, raw, amounts, used))

    pending: dict | None = None  # date line whose amounts sit on the next visual line (BNI)
    for item in parsed_lines:
        if isinstance(item, dict):  # SALDO AWAL: kept as an anchor row for the balance check
            item["row_number"] = len(results) + 1
            results.append(item)
            carry["last_saldo"], carry["pending"] = item["saldo"], 0
            last_top = pending = None
            continue
        if item is None:
            last_top = None
            pending = None
            continue
        line, raw, amounts, used = item
        top = line[0]["top"]

        free = [j for j in range(len(line)) if j not in used]
        tanggal, n_date = _leading_date([line[j] for j in free], layout, year)
        used.update(free[:n_date])
        desc_words = [w["text"] for j, w in enumerate(line) if j not in used]
        desc = " ".join(desc_words).strip() or None

        if amounts and not tanggal and pending and top - pending["top"] <= _SPLIT_ROW_MAX_GAP:
            tanggal = pending["tanggal"]
            desc = " ".join(x for x in (pending["desc"], desc) if x) or None
            raw = f"{pending['raw']} | {raw}"
        pending = None

        if not tanggal and not amounts:
            # Wrapped description of the previous transaction
            if desc:
                desc = _TIME_PREFIX.sub("", desc).strip() or None  # "23:59:59 WIB Bunga"
            if desc and results and last_top is not None and top - last_top <= _CONTINUATION_MAX_GAP:
                results[-1]["keterangan"] = f"{results[-1]['keterangan'] or ''} {desc}".strip()
                results[-1]["raw_text"] += " | " + raw
                last_top = top
            continue
        if not amounts:
            # A date with no money: either a period header, or a row whose amounts
            # are printed on the next line. Decided when that line arrives.
            pending = {"tanggal": tanggal, "desc": desc, "top": top, "raw": raw}
            continue

        row = {
            "row_number": len(results) + 1,
            "tanggal": tanggal or last_date,
            "keterangan": desc,
            "debit": None,
            "kredit": None,
            "saldo": None,
            "raw_text": raw,
        }
        mutasi: tuple[Decimal | None, str | None] | None = None
        for text, center, marker in amounts:
            column = min(amount_cols, key=lambda c: abs(amount_cols[c] - center))
            value = _parse_amount(text)
            if column == "mutasi":
                mutasi = (value, marker)
            else:
                row[column] = value
        if mutasi is not None and mutasi[0] is not None:
            row[_mutasi_side(mutasi, desc_words, row["saldo"], carry)] = abs(mutasi[0])
        if row["saldo"] is not None:
            carry["last_saldo"] = row["saldo"]
            carry["pending"] = 0
        else:
            carry["pending"] = carry.get("pending", 0) + 1
        results.append(row)
        last_date = row["tanggal"]
        last_top = line[0]["top"]

    # An opening row without its own date takes the date of the period's first transaction
    for i, r in enumerate(results):
        if r["tanggal"] is None and OPENING_BALANCE.search(r["keterangan"] or ""):
            r["tanggal"] = next((x["tanggal"] for x in results[i + 1:] if x["tanggal"]), None)
    return results


def _opening_line(line, raw, layout: ColumnLayout, amount_cols: dict, year: int | None):
    """A SALDO AWAL line as an anchor row, or None (noise) when its amount is not in
    the saldo column — e.g. the 'SALDO AWAL : 1,514,828.00' summary under BCA's table."""
    if "saldo" not in amount_cols:
        return None
    for w in reversed(line):
        center = (w["x0"] + w["x1"]) / 2
        if center <= layout.amount_left or not _AMOUNT_TOKEN.match(w["text"]):
            continue
        if min(amount_cols, key=lambda c: abs(amount_cols[c] - center)) != "saldo":
            return None
        saldo = _parse_amount(w["text"])
        if saldo is None:
            return None
        tanggal, _ = _leading_date(line, layout, year)
        return {
            "row_number": 0, "tanggal": tanggal, "keterangan": "SALDO AWAL",
            "debit": None, "kredit": None, "saldo": saldo, "raw_text": raw,
        }
    return None


def _mutasi_side(mutasi, desc_words: list[str], saldo, carry: dict) -> str:
    """Debit or kredit for an amount in a single MUTASI column.

    In order: a DB/CR marker printed after the amount; the change in balance,
    when this is the only movement since the last printed saldo; a CR/DB word
    in the description; finally the statement's convention (if it marks debits
    with a DB suffix, an unmarked amount is a credit).
    """
    value, marker = mutasi
    if marker:
        return "kredit" if marker == "cr" else "debit"
    prev = carry.get("last_saldo")
    if saldo is not None and prev is not None and not carry.get("pending"):
        tol = Decimal(str(settings.OCR_BALANCE_TOLERANCE))
        amount = abs(value)
        if abs(prev + amount - saldo) <= tol:
            return "kredit"
        if abs(prev - amount - saldo) <= tol:
            return "debit"
    for word in desc_words:
        side = _DESC_MARKERS.get(word.lower())
        if side:
            return side
    return "kredit" if carry.get("db_suffix") else "debit"


def _parse_layout_page(page, year: int | None, carry: dict) -> list[dict]:
    """Parse one pdfplumber page by word positions."""
    words = page.extract_words(x_tolerance=2, y_tolerance=2, keep_blank_chars=False)
    return _parse_layout_words(words, year, carry)


def _words_to_text(words: list[dict]) -> str:
    """Reading-order text from positioned words (used for OCR'd pages)."""
    return "\n".join(" ".join(w["text"] for w in line) for line in _group_lines(words))


def _parse_layout_words(words: list[dict], year: int | None, carry: dict) -> list[dict]:
    """Parse a page's positioned words. carry["layout"] keeps the header between pages."""
    lines = _group_lines(words)
    found = _find_header(lines)
    if found:
        carry["layout"], header_idx = found
        lines = lines[header_idx + 1:]
    layout = carry.get("layout")
    if layout is None:
        return []
    return _parse_layout_lines(lines, layout, year, carry)


# ── Page-level pipeline (phase 2: parser first, cloud LLM only for failed pages) ──

TEXT_PAGE_MIN_CHARS = 50     # fewer extractable characters than this → image-only (scanned) page
PAGE_MIN_FILL_RATE = 0.7     # share of a page's rows that need a date and an amount
PAGE_MIN_ROW_COVERAGE = 0.6  # parsed rows vs transaction-looking lines in the page text

_CANDIDATE_DATE = re.compile(r"^\s*(\d{1,2}[/\-.]\d{1,2}|\d{1,2}\s+[A-Za-z]{3,9}\b)")
_CANDIDATE_AMOUNT = re.compile(r"(?<![\d.,])\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{2})?(?!\d)")


class ScannedPDFError(Exception):
    """The PDF has no extractable text (scan/photo). Message is shown to the user."""

    def __init__(self) -> None:
        super().__init__(
            "PDF ini berupa hasil scan/foto (tidak ada teks yang bisa dibaca). "
            "Gunakan PDF rekening koran asli dari internet banking, atau scan ulang "
            "dengan resolusi lebih tinggi (minimal 300 dpi) dan posisi halaman lurus."
        )


@dataclass
class PageParse:
    page_number: int
    text: str
    rows: list[dict]
    candidates: int  # lines in the text that look like a transaction (date … amount)
    scanned: bool = False  # no text layer; text and rows come from OCR


def _count_candidate_lines(text: str) -> int:
    return sum(
        1 for line in text.splitlines()
        if _CANDIDATE_DATE.match(line) and _CANDIDATE_AMOUNT.search(line)
    )


def _good_rows(rows: list[dict]) -> int:
    return sum(
        1 for r in rows
        if r.get("tanggal") and (r.get("debit") or r.get("kredit") or r.get("saldo"))
    )


def parse_pages(
    file_path: str, bank_name: str | None = None, year: int | None = None, on_page=None
) -> list[PageParse]:
    """Run the deterministic parsers page by page (sync; call via to_thread).

    Each page is parsed three ways — word-position layout, pdfplumber tables,
    raw text lines — and the version that reconciles best with the running
    balance (continuing from the previous page's last saldo) is kept.
    Pages without a text layer are OCR'd (when an engine is available) and
    parsed by layout and text lines. Every row carries page_number.
    on_page(page_number, scanned) is called after each page.
    """
    from app.services import scan_ocr

    tolerance = settings.OCR_BALANCE_TOLERANCE
    table_settings = BANK_TABLE_SETTINGS.get(bank_name or "", BANK_TABLE_SETTINGS["default"])
    table_carry: dict = {}
    layout_carry: dict = {}
    anchor = None
    pages: list[PageParse] = []
    with pdfplumber.open(file_path) as pdf:
        for idx, page in enumerate(pdf.pages, 1):
            text = ""
            try:
                text = page.extract_text() or ""
            except Exception as e:
                logger.warning(f"Text extraction failed on page {idx}: {e}")

            scanned = len(text.strip()) < TEXT_PAGE_MIN_CHARS and scan_ocr.is_available()
            if scanned:
                words: list[dict] = []
                try:
                    words = scan_ocr.ocr_page_words(file_path, idx - 1)
                except Exception as e:
                    logger.warning(f"OCR failed on page {idx}: {e}")
                text = _words_to_text(words)
                parsers = (
                    ("layout", lambda: _parse_layout_words(words, year, layout_carry)),
                    ("text", lambda: _parse_text_lines(text, year)),
                )
            else:
                parsers = (
                    ("layout", lambda: _parse_layout_page(page, year, layout_carry)),
                    ("table", lambda: parse_bank_statement(
                        _extract_page_tables(page, table_settings), bank_name, year, table_carry)),
                    ("text", lambda: _parse_text_lines(text, year)),
                )

            candidates: list[list[dict]] = []
            for name, parse in parsers:
                try:
                    candidates.append(parse())
                except Exception as e:  # one parser tripping on an odd page must not sink it
                    logger.warning(f"{name} parser failed on page {idx}: {e}")
            rows = min(candidates, key=lambda c: _balance_score(c, anchor, tolerance), default=[])

            for r in rows:
                r["page_number"] = idx
            anchor = next((r["saldo"] for r in reversed(rows) if r.get("saldo") is not None), anchor)
            pages.append(PageParse(idx, text, rows, _count_candidate_lines(text), scanned))
            if on_page is not None:
                on_page(idx, scanned)
    return pages


def _page_failure(page: PageParse, verdicts: list[bool | None]) -> str | None:
    """Why this page's parser output can't be trusted, or None if it passes."""
    rows = page.rows
    if not rows:
        # Cover pages, summaries and disclaimers legitimately have no transactions
        return "no_rows" if page.candidates >= 2 else None
    if _good_rows(rows) / len(rows) < PAGE_MIN_FILL_RATE:
        return "low_fill"
    if page.candidates >= 3 and len(rows) < page.candidates * PAGE_MIN_ROW_COVERAGE:
        return "missing_rows"
    if any(v is False for v in verdicts):
        return "balance"
    if len(rows) >= 3 and all(v is None for v in verdicts):
        return "unverified"  # no saldo to check against — column mapping may be wrong
    return None


def evaluate_pages(pages: list[PageParse], tolerance) -> dict[int, str]:
    """Validate parser output per page. Returns {page_number: reason} for failed pages.

    The running balance is checked across the whole document so it carries over
    page breaks. When the first checkable row of a page already mismatches, the
    error may sit at the end of the previous page (e.g. a dropped last row), so
    that page is flagged as well.
    """
    all_rows = [r for p in pages for r in p.rows]
    verdicts = check_running_balance(all_rows, tolerance)
    failures: dict[int, str] = {}
    pos = 0
    prev_with_rows: int | None = None
    for page in pages:
        v = verdicts[pos:pos + len(page.rows)]
        pos += len(page.rows)
        reason = _page_failure(page, v)
        if reason:
            failures[page.page_number] = reason
        first_checked = next((x for x in v if x is not None), None)
        if first_checked is False and prev_with_rows is not None:
            failures.setdefault(prev_with_rows, "balance_next_page")
        if page.rows:
            prev_with_rows = page.page_number
    return failures


def _balance_score(rows: list[dict], anchor_saldo, tolerance) -> tuple[int, int]:
    """Lower is better. A mismatched row costs twice what a verified row earns,
    so an empty result never beats one with many verified rows and a single slip,
    yet a version with fewer misreads wins between two similar-sized results.
    Tie-break: more rows with a date and an amount."""
    seed = [{"saldo": anchor_saldo}] if anchor_saldo is not None else []
    v = check_running_balance(seed + rows, tolerance)[len(seed):]
    mismatches = sum(1 for x in v if x is False)
    matches = sum(1 for x in v if x is True)
    return (2 * mismatches - matches, -_good_rows(rows))


def _tag(rows: list[dict], source: str) -> list[dict]:
    for r in rows:
        r["source"] = source
    return rows


async def _report(on_progress, pages_done: int) -> None:
    if on_progress is None:
        return
    try:
        await on_progress(pages_done)
    except Exception as e:  # progress reporting must never break extraction
        logger.warning(f"OCR progress callback failed: {e}")


def _monotonic(on_progress):
    """Wrap a progress callback so the reported count never goes down."""
    if on_progress is None:
        return None
    high = {"n": 0}

    async def wrapped(pages_done: int) -> None:
        if pages_done > high["n"]:
            high["n"] = pages_done
            await on_progress(pages_done)

    return wrapped


def _anchor_before(final: dict[int, list[dict]], page_no: int):
    """Last printed saldo on the pages before page_no (as they stand now)."""
    for n in sorted((n for n in final if n < page_no), reverse=True):
        for r in reversed(final[n]):
            if r.get("saldo") is not None:
                return r["saldo"]
    return None


def _still_fails(page: PageParse, rows: list[dict], anchor, tolerance) -> bool:
    seed = [{"saldo": anchor}] if anchor is not None else []
    verdicts = check_running_balance(seed + rows, tolerance)[len(seed):]
    return _page_failure(
        PageParse(page.page_number, page.text, rows, page.candidates, page.scanned), verdicts
    ) is not None


async def process_pdf(
    file_path: str,
    bank_name: str | None = None,
    year: int | None = None,
    ai_model: str = "claude",
    on_progress=None,
) -> list[dict]:
    """Extract and parse a bank statement PDF into rows in statement order.

    Every page goes through the deterministic parser and is validated (fill
    rate, row coverage, running balance). Pages that fail are escalated:
      T1  local LLM (Ollama), if LOCAL_LLM_URL is set — page by page
      T2  cloud LLM, only under OCR_LLM_POLICY=local_first, only for pages
          T1 could not fix
    A tier's version of a page replaces the current one only if it scores at
    least as well on the running balance. Under local_only nothing leaves the
    server; under cloud_first the whole document goes to the cloud LLM.

    Pages without a text layer are OCR'd first (phase 4); their parser rows
    carry source "ocr".

    Every row carries "source" ("parser" | "ocr" | "local_llm" | "cloud_llm")
    and "page_number". on_progress (async, pages_done:int) is called as pages
    are finished; it never moves backwards. Raises ScannedPDFError when no
    page yields readable text.
    """
    from app.services import local_llm

    policy = settings.OCR_LLM_POLICY
    on_progress = _monotonic(on_progress)
    loop = asyncio.get_running_loop()

    def on_page(page_no: int, scanned: bool) -> None:
        # OCR is slow (seconds per page): show it on the progress bar. Reading
        # counts as half a page; validation/escalation below report the rest.
        if scanned:
            asyncio.run_coroutine_threadsafe(_report(on_progress, page_no // 2), loop)

    pages = await asyncio.to_thread(parse_pages, file_path, bank_name, year, on_page)
    if pages and all(len(p.text.strip()) < TEXT_PAGE_MIN_CHARS for p in pages):
        raise ScannedPDFError()

    if policy == "cloud_first":
        return await _process_cloud_first(file_path, pages, bank_name, year, ai_model, on_progress)

    tolerance = settings.OCR_BALANCE_TOLERANCE
    failures = evaluate_pages(pages, tolerance)
    done = len(pages) - len(failures)
    await _report(on_progress, done)

    final: dict[int, list[dict]] = {
        p.page_number: _tag(p.rows, "ocr" if p.scanned else "parser") for p in pages
    }
    remaining = sorted(failures)
    fixed_local = replaced_cloud = 0

    # T1: local LLM, one page at a time (the GPU handles one request at a time anyway)
    if remaining and local_llm.is_enabled():
        from app.services.llm_ocr_service import structure_local_page

        still: list[int] = []
        for i, n in enumerate(remaining):
            page = pages[n - 1]
            try:
                rows = await structure_local_page(n, page.text, bank_name, year)
            except local_llm.LocalLLMError as e:
                logger.warning(f"Local LLM unavailable ({e}); skipping local tier for the rest of this file")
                still.extend(remaining[i:])
                break
            anchor = _anchor_before(final, n)
            if rows and _balance_score(rows, anchor, tolerance) <= _balance_score(final[n], anchor, tolerance):
                final[n] = _tag(rows, "local_llm")
            if _still_fails(page, final[n], anchor, tolerance):
                still.append(n)
            else:
                fixed_local += 1
                done += 1
                await _report(on_progress, done)
        remaining = still

    # T2: cloud LLM for whatever the local tier could not fix
    if remaining and policy == "local_first":
        from app.services.llm_ocr_service import structure_pages

        base = done

        async def _cloud_progress(n_done: int) -> None:
            await _report(on_progress, base + n_done)

        chunks = await structure_pages(
            [(n, pages[n - 1].text) for n in remaining], bank_name, year, ai_model, _cloud_progress
        )
        for page_numbers, llm_rows in chunks:  # page order, so anchors below are final
            if not llm_rows:
                continue  # LLM unreachable or found nothing: keep what we have
            first = page_numbers[0]
            anchor = _anchor_before(final, first)
            current = [r for n in page_numbers for r in final[n]]
            if _balance_score(llm_rows, anchor, tolerance) <= _balance_score(current, anchor, tolerance):
                for n in page_numbers:
                    final[n] = []
                final[first] = _tag(llm_rows, "cloud_llm")
                replaced_cloud += len(page_numbers)
    await _report(on_progress, len(pages))

    rows = [r for n in sorted(final) for r in final[n]]
    for idx, r in enumerate(rows, 1):
        r["row_number"] = idx
    reasons: dict[str, int] = {}
    for reason in failures.values():
        reasons[reason] = reasons.get(reason, 0) + 1
    logger.warning(
        f"OCR {policy}: {len(pages)} pages ({sum(p.scanned for p in pages)} scanned), "
        f"{len(failures)} failed validation {reasons}, "
        f"{fixed_local} fixed by local LLM, {len(remaining)} left for cloud/manual "
        f"({replaced_cloud} replaced by cloud), {len(rows)} rows, file={file_path}"
    )
    return rows


async def _process_cloud_first(
    file_path: str,
    pages: list[PageParse],
    bank_name: str | None,
    year: int | None,
    ai_model: str,
    on_progress,
) -> list[dict]:
    from app.services.llm_ocr_service import (
        structure_with_llm,
        check_extraction_quality,
        QUALITY_FILL_RATE,
        QUALITY_MIN_ROWS,
    )

    logger.warning(f"Starting LLM OCR (cloud_first): bank={bank_name}, model={ai_model}, file={file_path}")
    llm_results: list[dict] = []
    try:
        llm_results = await structure_with_llm(file_path, bank_name, year, ai_model, on_progress)
    except Exception as e:
        logger.warning(f"LLM OCR failed ({e}), falling back to heuristic...")

    fill_rate, total_rows = check_extraction_quality(llm_results)
    if total_rows >= QUALITY_MIN_ROWS and fill_rate >= QUALITY_FILL_RATE:
        logger.warning(f"LLM OCR success: {total_rows} rows, fill_rate={fill_rate:.0%}")
        return _tag(llm_results, "cloud_llm")

    heuristic_results = [r for p in pages for r in p.rows]
    for idx, r in enumerate(heuristic_results, 1):
        r["row_number"] = idx
    heur_fill_rate, heur_total = check_extraction_quality(heuristic_results)
    logger.warning(
        f"LLM OCR quality low (rows={total_rows}, fill_rate={fill_rate:.0%}); "
        f"heuristic: {heur_total} rows, fill_rate={heur_fill_rate:.0%}"
    )

    if not llm_results:
        return _tag(heuristic_results, "parser")
    if not heuristic_results:
        return _tag(llm_results, "cloud_llm")
    # Neither passed the quality bar outright — pick whichever is better.
    if heur_fill_rate > fill_rate or (heur_fill_rate == fill_rate and heur_total > total_rows):
        return _tag(heuristic_results, "parser")
    return _tag(llm_results, "cloud_llm")


def get_total_pages(file_path: str) -> int:
    """Get total pages in a PDF."""
    with pdfplumber.open(file_path) as pdf:
        return len(pdf.pages)


def export_to_excel(
    results: list[dict],
    output_path: str,
    bank_name: str | None = None,
) -> str:
    """Export OCR results to a formatted Excel file."""
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Rekening Koran"

    # Styles
    header_font = Font(name="Calibri", bold=True, color="FFFFFF", size=11)
    header_fill = PatternFill(start_color="1E3A5F", end_color="1E3A5F", fill_type="solid")
    header_alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    thin_border = Border(
        left=Side(style="thin"),
        right=Side(style="thin"),
        top=Side(style="thin"),
        bottom=Side(style="thin"),
    )
    money_format = '#,##0.00'
    date_format = 'DD/MM/YYYY'

    # Title row
    title = f"Rekening Koran - {(bank_name or 'Bank').upper()}"
    ws.merge_cells("A1:F1")
    title_cell = ws["A1"]
    title_cell.value = title
    title_cell.font = Font(name="Calibri", bold=True, size=14, color="1E3A5F")
    title_cell.alignment = Alignment(horizontal="left", vertical="center")
    ws.row_dimensions[1].height = 30

    # Subtitle
    ws.merge_cells("A2:F2")
    ws["A2"].value = f"Diekspor pada: {datetime.now().strftime('%d/%m/%Y %H:%M')}"
    ws["A2"].font = Font(name="Calibri", size=9, color="666666")
    ws.row_dimensions[2].height = 20

    # Headers
    headers = ["No", "Tanggal", "Keterangan", "Debit", "Kredit", "Saldo"]
    col_widths = [6, 14, 45, 18, 18, 18]
    for col_idx, (header, width) in enumerate(zip(headers, col_widths), 1):
        cell = ws.cell(row=4, column=col_idx, value=header)
        cell.font = header_font
        cell.fill = header_fill
        cell.alignment = header_alignment
        cell.border = thin_border
        ws.column_dimensions[openpyxl.utils.get_column_letter(col_idx)].width = width

    # Data rows
    for i, row in enumerate(results, 1):
        r = i + 4
        ws.cell(row=r, column=1, value=i).border = thin_border
        ws.cell(row=r, column=1).alignment = Alignment(horizontal="center")

        date_cell = ws.cell(row=r, column=2, value=row.get("tanggal"))
        date_cell.border = thin_border
        date_cell.number_format = date_format

        ws.cell(row=r, column=3, value=row.get("keterangan")).border = thin_border

        for col, key in [(4, "debit"), (5, "kredit"), (6, "saldo")]:
            val = row.get(key)
            cell = ws.cell(row=r, column=col, value=float(val) if val is not None else None)
            cell.border = thin_border
            cell.number_format = money_format
            cell.alignment = Alignment(horizontal="right")

    # Summary row
    if results:
        summary_row = len(results) + 5
        ws.cell(row=summary_row, column=3, value="TOTAL").font = Font(bold=True)
        ws.cell(row=summary_row, column=3).border = thin_border

        for col in [4, 5]:
            cell = ws.cell(row=summary_row, column=col)
            start_cell = openpyxl.utils.get_column_letter(col) + "5"
            end_cell = openpyxl.utils.get_column_letter(col) + str(summary_row - 1)
            cell.value = f"=SUM({start_cell}:{end_cell})"
            cell.font = Font(bold=True)
            cell.number_format = money_format
            cell.border = thin_border
            cell.alignment = Alignment(horizontal="right")

    Path(output_path).parent.mkdir(parents=True, exist_ok=True)
    wb.save(output_path)
    return output_path
