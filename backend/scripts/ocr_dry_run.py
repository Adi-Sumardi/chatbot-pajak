"""Run the deterministic OCR parser on PDFs locally and report, per page, whether it
validated or would be escalated to the cloud LLM. Nothing is sent anywhere.

Usage (from backend/):
    python -m scripts.ocr_dry_run statement.pdf [more.pdf ...] [--bank bca] [--year 2026] [--rows]
"""

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.config import get_settings  # noqa: E402
from app.services.balance_check import check_running_balance, summarize  # noqa: E402
from app.services.ocr_service import (  # noqa: E402
    TEXT_PAGE_MIN_CHARS,
    detect_bank_from_pdf,
    evaluate_pages,
    parse_pages,
)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("pdfs", nargs="+")
    ap.add_argument("--bank", help="bank key (bca, mandiri, ...); auto-detected if omitted")
    ap.add_argument("--year", type=int)
    ap.add_argument("--rows", action="store_true", help="print every parsed row")
    args = ap.parse_args()
    tolerance = get_settings().OCR_BALANCE_TOLERANCE

    for pdf in args.pdfs:
        bank = args.bank or detect_bank_from_pdf(pdf)
        pages = parse_pages(pdf, bank, args.year)
        failures = evaluate_pages(pages, tolerance)
        rows = [r for p in pages for r in p.rows]
        stats = summarize(check_running_balance(rows, tolerance))

        print(f"\n=== {pdf}  (bank={bank or '?'}, {len(pages)} pages, {len(rows)} rows)")
        for p in pages:
            note = "scan/no text" if len(p.text.strip()) < TEXT_PAGE_MIN_CHARS else ""
            status = f"→ CLOUD ({failures[p.page_number]})" if p.page_number in failures else "ok"
            print(f"  page {p.page_number:>3}: {len(p.rows):>3} rows, {p.candidates:>3} tx-like lines  {status} {note}")
            if args.rows:
                for r in p.rows:
                    print(f"      {r['tanggal']}  {(r['keterangan'] or '')[:40]:<40} "
                          f"D={r['debit']}  K={r['kredit']}  S={r['saldo']}")
        share = len(failures) / len(pages) if pages else 0
        print(f"  saldo: {stats['ok']} cocok, {stats['mismatch']} tidak cocok, {stats['unchecked']} tak bisa dicek")
        print(f"  pages to cloud under local_first: {len(failures)}/{len(pages)} ({share:.0%})")


if __name__ == "__main__":
    main()
