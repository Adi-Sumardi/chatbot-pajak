"""Run the deterministic OCR parser on PDFs and report, per page, whether it
validated or would be escalated. Nothing is sent to a cloud API.

With --local, pages that fail are also sent to the local LLM (LOCAL_LLM_URL,
Ollama) to measure how many it fixes and how long each page takes.

Usage (from backend/):
    python -m scripts.ocr_dry_run statement.pdf [more.pdf ...] [--bank bca] [--year 2026] [--rows] [--local]
"""

import argparse
import asyncio
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.config import get_settings  # noqa: E402
from app.services.balance_check import check_running_balance, summarize  # noqa: E402
from app.services.ocr_service import (  # noqa: E402
    TEXT_PAGE_MIN_CHARS,
    _anchor_before,
    _balance_score,
    _still_fails,
    detect_bank_from_pdf,
    evaluate_pages,
    parse_pages,
)


def _try_local(pages, failures, bank, year, tolerance) -> None:
    from app.services import local_llm
    from app.services.llm_ocr_service import structure_local_page

    if not local_llm.is_enabled():
        print("  --local: LOCAL_LLM_URL is not set")
        return
    final = {p.page_number: p.rows for p in pages}
    fixed = 0
    started = time.perf_counter()
    for n in sorted(failures):
        page = pages[n - 1]
        t0 = time.perf_counter()
        try:
            rows = asyncio.run(structure_local_page(n, page.text, bank, year))
        except local_llm.LocalLLMError as e:
            print(f"  local page {n:>3}: ERROR {e}")
            return
        anchor = _anchor_before(final, n)
        better = rows and _balance_score(rows, anchor, tolerance) <= _balance_score(final[n], anchor, tolerance)
        if better:
            final[n] = rows
        ok = not _still_fails(page, final[n], anchor, tolerance)
        fixed += ok
        print(f"  local page {n:>3}: {len(rows):>3} rows in {time.perf_counter() - t0:5.1f}s  "
              f"{'FIXED' if ok else ('better but still failing → cloud' if better else 'not better → cloud')}")
    if failures:
        print(f"  local tier: fixed {fixed}/{len(failures)} pages in {time.perf_counter() - started:.0f}s")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("pdfs", nargs="+")
    ap.add_argument("--bank", help="bank key (bca, mandiri, ...); auto-detected if omitted")
    ap.add_argument("--year", type=int)
    ap.add_argument("--rows", action="store_true", help="print every parsed row")
    ap.add_argument("--local", action="store_true", help="also run failed pages through the local LLM")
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
            status = f"→ ESCALATE ({failures[p.page_number]})" if p.page_number in failures else "ok"
            print(f"  page {p.page_number:>3}: {len(p.rows):>3} rows, {p.candidates:>3} tx-like lines  {status} {note}")
            if args.rows:
                for r in p.rows:
                    print(f"      {r['tanggal']}  {(r['keterangan'] or '')[:40]:<40} "
                          f"D={r['debit']}  K={r['kredit']}  S={r['saldo']}")
        share = len(failures) / len(pages) if pages else 0
        print(f"  saldo: {stats['ok']} cocok, {stats['mismatch']} tidak cocok, {stats['unchecked']} tak bisa dicek")
        print(f"  pages failing the parser: {len(failures)}/{len(pages)} ({share:.0%})")
        if args.local:
            _try_local(pages, failures, bank, args.year, tolerance)


if __name__ == "__main__":
    main()
