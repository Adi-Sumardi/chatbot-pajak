"""Tests for the phase-2 OCR pipeline: deterministic parser per page, validation,
and escalation of only the failed pages to the cloud LLM."""

import json
from datetime import date
from decimal import Decimal

import pytest

from app.services import llm_ocr_service, ocr_service, scan_ocr
from app.services.ocr_service import (
    ScannedPDFError,
    _parse_text_lines,
    evaluate_pages,
    parse_pages,
    process_pdf,
)

# ---------------------------------------------------------------- PDF builder


def _pdf(pages: list[list[list[tuple[float, str]]]]) -> bytes:
    """Build a text PDF. pages -> lines -> [(x, text), ...]; lines are 14pt apart."""
    objs: list[bytes] = [b"<< /Type /Catalog /Pages 2 0 R >>"]
    ids = [3 + 2 * i for i in range(len(pages))]
    kids = " ".join(f"{p} 0 R" for p in ids).encode()
    objs.append(b"<< /Type /Pages /Kids [" + kids + b"] /Count " + str(len(pages)).encode() + b" >>")
    font = 3 + 2 * len(pages)
    for pid, lines in zip(ids, pages):
        ops = ["BT /F1 9 Tf"]
        for k, line in enumerate(lines):
            for x, text in line:
                text = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
                ops.append(f"1 0 0 1 {x} {760 - 14 * k} Tm ({text}) Tj")
        ops.append("ET")
        stream = "\n".join(ops).encode()
        objs.append(
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents "
            + str(pid + 1).encode() + b" 0 R /Resources << /Font << /F1 "
            + str(font).encode() + b" 0 R >> >> >>"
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


def _idr(n: int) -> str:
    return f"{n:,.2f}".replace(",", "X").replace(".", ",").replace("X", ".")


COLS = (40, 90, 300, 380, 460)  # tanggal, keterangan, debit, kredit, saldo


def _line(*cells: str) -> list[tuple[float, str]]:
    return [(x, v) for x, v in zip(COLS, cells) if v]


def _statement(tmp_path, corrupt_page2_row: int | None = None, rows_per_page: int = 12):
    """Two-page statement, separate debit/kredit columns, header on page 1 only.

    Returns (pdf_path, expected rows per page as dicts).
    """
    saldo = 5_000_000
    p1 = [[(40, "REKENING KORAN BANK CONTOH")], [(40, "PERIODE JANUARI 2026")],
          _line("TANGGAL", "KETERANGAN", "DEBIT", "KREDIT", "SALDO"),
          _line("01/01", "SALDO AWAL", "", "", _idr(saldo))]
    p2: list = []
    # SALDO AWAL is kept as a saldo-only anchor row
    expected: dict[int, list[dict]] = {1: [{"debit": None, "kredit": None, "saldo": Decimal(saldo)}], 2: []}
    for i in range(1, 2 * rows_per_page + 1):
        page = 1 if i <= rows_per_page else 2
        amount = 10_000 * (i * 7 % 40 + 1)
        day = f"{min(i + 1, 28):02d}/01"
        if i % 3 == 0:
            saldo -= amount
            cells = (day, "TARIK TUNAI ATM", _idr(amount), "", _idr(saldo))
            exp = {"debit": Decimal(amount), "kredit": None}
        else:
            saldo += amount
            cells = (day, f"TRANSFER MASUK REF{i}", "", _idr(amount), _idr(saldo))
            exp = {"debit": None, "kredit": Decimal(amount)}
        exp["saldo"] = Decimal(saldo)
        printed = list(cells)
        if page == 2 and corrupt_page2_row == len(expected[2]):
            printed[4] = _idr(saldo + 3_000_000)  # misprinted digit → balance breaks here
        (p1 if page == 1 else p2).append(_line(*printed))
        expected[page].append(exp)
    p2.append([(40, "Halaman 2 dari 2")])
    path = tmp_path / "statement.pdf"
    path.write_bytes(_pdf([p1, p2]))
    return str(path), expected


# ---------------------------------------------------------------- parser


class TestParser:
    def test_header_on_first_page_only_carries_over(self, tmp_path):
        path, expected = _statement(tmp_path)
        pages = parse_pages(path, "bca", 2026)

        for page in pages:
            got = [{k: r[k] for k in ("debit", "kredit", "saldo")} for r in page.rows]
            assert got == expected[page.page_number]
            assert all(r["page_number"] == page.page_number for r in page.rows)
        assert pages[1].rows[1]["keterangan"] == "TRANSFER MASUK REF14"
        assert evaluate_pages(pages, 1) == {}

    def test_mutasi_column_with_markers_and_wrapped_description(self, tmp_path):
        cols = (40, 90, 330, 430)
        lines = [
            [(x, t) for x, t in zip(cols, ("TANGGAL", "KETERANGAN", "MUTASI", "SALDO"))],
            [(40, "02/01"), (90, "TRSF E-BANKING"), (330, "1.000.000,00"), (385, "CR"), (430, "6.000.000,00")],
            [(90, "DARI BUDI SANTOSO")],
            [(40, "03/01"), (90, "BIAYA ADM"), (330, "15.000,00"), (385, "DB"), (430, "5.985.000,00")],
            [(40, "04/01"), (90, "TARIK TUNAI"), (330, "500.000,00"), (385, "DB"), (430, "5.485.000,00")],
            [(40, "SALDO AWAL :"), (330, "5.000.000,00")],
            [(40, "MUTASI CR :"), (330, "1.000.000,00"), (400, "1")],
            [(40, "MUTASI DB :"), (330, "515.000,00"), (400, "2")],
            [(40, "SALDO AKHIR :"), (330, "5.485.000,00")],
        ]
        path = tmp_path / "bca.pdf"
        path.write_bytes(_pdf([lines]))
        rows = parse_pages(str(path), "bca", 2026)[0].rows

        assert [(r["debit"], r["kredit"], r["saldo"]) for r in rows] == [
            (None, Decimal("1000000.00"), Decimal("6000000.00")),
            (Decimal("15000.00"), None, Decimal("5985000.00")),
            (Decimal("500000.00"), None, Decimal("5485000.00")),
        ]
        assert rows[0]["keterangan"] == "TRSF E-BANKING DARI BUDI SANTOSO"

    def test_bca_real_layout(self, tmp_path):
        """Real BCA e-statement layout: description starts left of the KETERANGAN
        header, CR sits in the description, debits carry a DB suffix after the
        amount, English number format, saldo printed only on some rows, the
        header repeats on every page and the summary sits on the last page."""
        hdr = [(33, "TANGGAL"), (164, "KETERANGAN"), (308, "CBG"), (380, "MUTASI"), (501, "SALDO")]
        p1 = [
            hdr,
            [(44, "01/10"), (89, "TRSF E-BANKING CR"), (194, "0110/FTSCY/WS95031"), (399, "50,400.00"), (525, "1,825,642.76")],
            [(194, "50400.00")],
            [(194, "STEVEN")],
            [(44, "01/10"), (89, "BI-FAST CR"), (194, "BIF TRANSFER DR"), (399, "45,000.00")],
            [(194, "TRIMA DARA")],
            [(44, "01/10"), (89, "TRSF E-BANKING CR"), (194, "0110/FTSCY/WS95031"), (399, "60,300.00"), (525, "1,930,942.76")],
        ]
        p2 = [
            hdr,
            [(44, "02/10"), (89, "TRSF E-BANKING DB"), (194, "0210/FTSCY/WS95321"), (399, "900,000.00"), (440, "DB"), (525, "1,030,942.76")],
            [(44, "03/10"), (89, "KR OTOMATIS"), (194, "LLG-ANTAR BANK"), (399, "100,000.00"), (525, "1,130,942.76")],
            [(44, "03/10"), (89, "BIAYA ADM"), (308, "0998"), (399, "30,000.00"), (440, "DB")],
            [(44, "04/10"), (89, "SETORAN TUNAI"), (399, "19,057.24"), (525, "1,120,000.00")],
            [(33, "SALDO AWAL :"), (399, "1,775,242.76")],
            [(33, "MUTASI CR :"), (399, "274,757.24"), (480, "5")],
            [(33, "MUTASI DB :"), (399, "930,000.00"), (480, "2")],
        ]
        path = tmp_path / "bca_real.pdf"
        path.write_bytes(_pdf([p1, p2]))
        pages = parse_pages(str(path), "bca", 2026)
        rows = [r for p in pages for r in p.rows]

        assert [(r["debit"], r["kredit"]) for r in rows] == [
            (None, Decimal("50400.00")),
            (None, Decimal("45000.00")),
            (None, Decimal("60300.00")),
            (Decimal("900000.00"), None),
            (None, Decimal("100000.00")),
            (Decimal("30000.00"), None),
            (None, Decimal("19057.24")),
        ]
        assert rows[0]["keterangan"].startswith("TRSF E-BANKING CR")
        assert rows[0]["tanggal"] == date(2026, 10, 1)
        assert evaluate_pages(pages, 1) == {}

    def test_text_line_marker_then_balance(self):
        rows = _parse_text_lines("05/01 BIAYA ADM 15.000,00 DB 4.985.000,00", 2026)
        assert (rows[0]["debit"], rows[0]["kredit"], rows[0]["saldo"]) == (
            Decimal("15000.00"), None, Decimal("4985000.00"),
        )

    def test_balance_break_flags_the_page(self, tmp_path):
        path, _ = _statement(tmp_path, corrupt_page2_row=4)
        failures = evaluate_pages(parse_pages(path, "bca", 2026), 1)
        assert failures == {2: "balance"}

    def test_mismatch_on_first_row_also_flags_previous_page(self, tmp_path):
        path, _ = _statement(tmp_path, corrupt_page2_row=0)
        failures = evaluate_pages(parse_pages(path, "bca", 2026), 1)
        assert failures == {1: "balance_next_page", 2: "balance"}


# ---------------------------------------------------------------- pipeline


def _llm_rows(expected: list[dict], page: int) -> list[dict]:
    return [
        dict(row_number=i, page_number=page, tanggal=date(2026, 1, 15), keterangan="X", raw_text="{}", **e)
        for i, e in enumerate(expected, 1)
    ]


@pytest.mark.asyncio
class TestPipeline:
    async def test_local_first_sends_only_failed_page(self, tmp_path, monkeypatch):
        path, expected = _statement(tmp_path, corrupt_page2_row=4)
        sent: list[list[int]] = []

        async def fake_structure_pages(pages, bank, year, ai_model, on_progress=None):
            sent.append([n for n, _ in pages])
            assert "TARIK TUNAI" in pages[0][1]  # the page text is what gets sent
            await on_progress(1)
            return [([2], _llm_rows(expected[2], 2))]

        monkeypatch.setattr(ocr_service.settings, "OCR_LLM_POLICY", "local_first")
        monkeypatch.setattr(llm_ocr_service, "structure_pages", fake_structure_pages)
        progress: list[int] = []

        async def on_progress(n):
            progress.append(n)

        rows = await process_pdf(path, "bca", 2026, "claude", on_progress)

        assert sent == [[2]]
        assert [r["source"] for r in rows] == ["parser"] * 13 + ["cloud_llm"] * 12
        assert [r["row_number"] for r in rows] == list(range(1, 26))
        assert rows[13 + 4]["saldo"] == expected[2][4]["saldo"]  # corrected by the LLM
        assert progress == [1, 2]  # never repeats or goes backwards

    async def test_worse_llm_answer_is_rejected(self, tmp_path, monkeypatch):
        path, expected = _statement(tmp_path, corrupt_page2_row=4)
        garbage = [dict(e, saldo=Decimal(1)) for e in expected[2]]

        async def fake_structure_pages(pages, *args, **kwargs):
            return [([2], _llm_rows(garbage, 2))]

        monkeypatch.setattr(ocr_service.settings, "OCR_LLM_POLICY", "local_first")
        monkeypatch.setattr(llm_ocr_service, "structure_pages", fake_structure_pages)
        rows = await process_pdf(path, "bca", 2026)
        assert {r["source"] for r in rows} == {"parser"}
        assert len(rows) == 25

    async def test_unreachable_llm_keeps_parser_rows(self, tmp_path, monkeypatch):
        path, _ = _statement(tmp_path, corrupt_page2_row=4)

        async def fake_structure_pages(pages, *args, **kwargs):
            return [([2], None)]

        monkeypatch.setattr(ocr_service.settings, "OCR_LLM_POLICY", "local_first")
        monkeypatch.setattr(llm_ocr_service, "structure_pages", fake_structure_pages)
        rows = await process_pdf(path, "bca", 2026)
        assert len(rows) == 25 and {r["source"] for r in rows} == {"parser"}

    async def test_local_only_never_calls_llm(self, tmp_path, monkeypatch):
        path, _ = _statement(tmp_path, corrupt_page2_row=4)

        async def must_not_run(*args, **kwargs):
            raise AssertionError("cloud LLM called under local_only")

        monkeypatch.setattr(ocr_service.settings, "OCR_LLM_POLICY", "local_only")
        monkeypatch.setattr(llm_ocr_service, "structure_pages", must_not_run)
        monkeypatch.setattr(llm_ocr_service, "structure_with_llm", must_not_run)
        rows = await process_pdf(path, "bca", 2026)
        assert len(rows) == 25 and {r["source"] for r in rows} == {"parser"}

    async def test_clean_statement_makes_no_llm_call(self, tmp_path, monkeypatch):
        path, _ = _statement(tmp_path)

        async def must_not_run(*args, **kwargs):
            raise AssertionError("LLM called for a statement that validated")

        monkeypatch.setattr(ocr_service.settings, "OCR_LLM_POLICY", "local_first")
        monkeypatch.setattr(llm_ocr_service, "structure_pages", must_not_run)
        rows = await process_pdf(path, "bca", 2026)
        assert len(rows) == 25

    async def test_image_only_pdf_raises_without_ocr_engine(self, tmp_path, monkeypatch):
        monkeypatch.setattr(scan_ocr, "is_available", lambda: False)
        path = tmp_path / "scan.pdf"
        path.write_bytes(_pdf([[], []]))
        with pytest.raises(ScannedPDFError):
            await process_pdf(str(path), "bca", 2026)


# ---------------------------------------------------------------- LLM page calls


@pytest.mark.asyncio
class TestStructurePages:
    async def test_groups_consecutive_pages_and_keeps_page_numbers(self, monkeypatch):
        prompts: list[str] = []

        async def fake_claude(prompt: str) -> str:
            prompts.append(prompt)
            page = int(prompt.split("[Halaman ")[1].split("]")[0])
            return json.dumps([
                {"tanggal": "02/01/2026", "keterangan": "A", "kredit": 10, "saldo": 110, "halaman": page},
                {"tanggal": "03/01/2026", "keterangan": "B", "debit": 5, "saldo": 105, "halaman": 99},
            ])

        monkeypatch.setattr(llm_ocr_service, "_call_claude", fake_claude)
        out = await llm_ocr_service.structure_pages(
            [(2, "teks 2"), (3, "teks 3"), (4, "   "), (7, "teks 7")], ai_model="claude"
        )

        assert [nums for nums, _ in out] == [[2, 3], [7]]
        assert len(prompts) == 2
        rows = out[1][1]
        assert [r["page_number"] for r in rows] == [7, 7]  # out-of-range "halaman" → first page

    async def test_both_providers_down_returns_none(self, monkeypatch):
        async def down(prompt: str) -> str:
            raise RuntimeError("503")

        monkeypatch.setattr(llm_ocr_service, "_call_claude", down)
        monkeypatch.setattr(llm_ocr_service, "_call_openai", down)
        out = await llm_ocr_service.structure_pages([(1, "teks")], ai_model="claude")
        assert out == [([1], None)]


# ---------------------------------------------------------------- local tier (phase 3)


@pytest.fixture
def local_enabled(monkeypatch):
    from app.services import local_llm

    monkeypatch.setattr(local_llm, "is_enabled", lambda: True)
    monkeypatch.setattr(ocr_service.settings, "OCR_LLM_POLICY", "local_first")


@pytest.mark.asyncio
class TestLocalTier:
    async def test_local_fix_means_no_cloud_call(self, tmp_path, monkeypatch, local_enabled):
        path, expected = _statement(tmp_path, corrupt_page2_row=4)
        asked: list[int] = []

        async def fake_local(page_no, text, bank, year):
            asked.append(page_no)
            return _llm_rows(expected[page_no], page_no)

        async def no_cloud(*args, **kwargs):
            raise AssertionError("cloud called although the local LLM fixed the page")

        monkeypatch.setattr(llm_ocr_service, "structure_local_page", fake_local)
        monkeypatch.setattr(llm_ocr_service, "structure_pages", no_cloud)
        progress: list[int] = []

        async def on_progress(n):
            progress.append(n)

        rows = await process_pdf(path, "bca", 2026, "claude", on_progress)
        assert asked == [2]
        assert [r["source"] for r in rows] == ["parser"] * 13 + ["local_llm"] * 12
        assert progress == [1, 2]  # never repeats or goes backwards

    async def test_unfixed_page_goes_to_cloud(self, tmp_path, monkeypatch, local_enabled):
        path, expected = _statement(tmp_path, corrupt_page2_row=4)
        sent: list[list[int]] = []

        async def bad_local(page_no, text, bank, year):
            return []  # model produced nothing usable

        async def cloud(pages, *args, **kwargs):
            sent.append([n for n, _ in pages])
            return [([2], _llm_rows(expected[2], 2))]

        monkeypatch.setattr(llm_ocr_service, "structure_local_page", bad_local)
        monkeypatch.setattr(llm_ocr_service, "structure_pages", cloud)
        rows = await process_pdf(path, "bca", 2026)
        assert sent == [[2]]
        assert rows[-1]["source"] == "cloud_llm"

    async def test_local_server_down_falls_through_to_cloud(self, tmp_path, monkeypatch, local_enabled):
        from app.services.local_llm import LocalLLMError

        path, expected = _statement(tmp_path, corrupt_page2_row=0)  # pages 1 and 2 fail
        calls = 0

        async def down(page_no, text, bank, year):
            nonlocal calls
            calls += 1
            raise LocalLLMError("ConnectError")

        sent: list[list[int]] = []

        async def cloud(pages, *args, **kwargs):
            sent.append([n for n, _ in pages])
            return [([1, 2], None)]

        monkeypatch.setattr(llm_ocr_service, "structure_local_page", down)
        monkeypatch.setattr(llm_ocr_service, "structure_pages", cloud)
        await process_pdf(path, "bca", 2026)
        assert calls == 1  # gave up on the local tier after the first connection failure
        assert sent == [[1, 2]]

    async def test_local_only_uses_local_but_never_cloud(self, tmp_path, monkeypatch, local_enabled):
        path, expected = _statement(tmp_path, corrupt_page2_row=4)
        monkeypatch.setattr(ocr_service.settings, "OCR_LLM_POLICY", "local_only")

        async def fake_local(page_no, text, bank, year):
            return _llm_rows(expected[page_no], page_no)

        async def no_cloud(*args, **kwargs):
            raise AssertionError("cloud called under local_only")

        monkeypatch.setattr(llm_ocr_service, "structure_local_page", fake_local)
        monkeypatch.setattr(llm_ocr_service, "structure_pages", no_cloud)
        rows = await process_pdf(path, "bca", 2026)
        assert rows[-1]["source"] == "local_llm"


class TestLocalRows:
    def test_parses_rows_and_drops_noise(self):
        raw = (
            "Berikut hasilnya:\n"
            "TANGGAL | KETERANGAN | DEBIT | KREDIT | SALDO\n"
            "02/01/2026 | TRSF MASUK | BUDI | | 1000000.00 | 6000000.00\n"  # stray "|" in description
            "03/01/2026\tBIAYA ADM\t15.000,00\t\t5985000\n"
            "04/01/2026 | TARIK TUN"  # cut off mid-line
        )
        rows = llm_ocr_service._parse_local_rows(raw, 3)
        assert [(r["debit"], r["kredit"], r["saldo"]) for r in rows] == [
            (None, Decimal("1000000.00"), Decimal("6000000.00")),
            (Decimal("15000.00"), None, Decimal("5985000")),
        ]
        assert {r["page_number"] for r in rows} == {3}
        assert rows[0]["keterangan"] == "TRSF MASUK BUDI"


@pytest.mark.asyncio
class TestLocalTitle:
    async def test_title_uses_local_llm_when_configured(self, monkeypatch):
        from app.services import ai_service, local_llm

        async def fake_generate(prompt, **kwargs):
            return '"Hitung PPh 21 Karyawan Tetap"\n'

        monkeypatch.setattr(local_llm, "is_enabled", lambda: True)
        monkeypatch.setattr(local_llm, "generate", fake_generate)
        assert await ai_service.generate_title("berapa pph 21 karyawan tetap?") == "Hitung PPh 21 Karyawan Tetap"

    async def test_title_falls_back_when_local_down(self, monkeypatch):
        from app.services import ai_service, local_llm

        async def down(prompt, **kwargs):
            raise local_llm.LocalLLMError("timeout")

        monkeypatch.setattr(local_llm, "is_enabled", lambda: True)
        monkeypatch.setattr(local_llm, "generate", down)
        monkeypatch.setattr(ai_service.settings, "OPENAI_API_KEY", "")  # cloud fails too → truncated message
        title = await ai_service.generate_title("pertanyaan pendek", ai_model="openai")
        assert title == "pertanyaan pendek"


# ---------------------------------------------------------------- scanned pages (phase 4)


def _fake_ocr_from(native_path: str):
    """An OCR engine that 'reads' a scan by returning the native PDF's words as
    OCR line boxes would arrive: one box per cell, split back into words."""
    import pdfplumber

    with pdfplumber.open(native_path) as pdf:
        per_page = [p.extract_words(x_tolerance=2, y_tolerance=2) for p in pdf.pages]

    def ocr_page_words(path, page_index):
        boxes, texts = [], []
        for w in per_page[page_index]:
            x0, x1, y0, y1 = w["x0"], w["x1"], w["top"], w["bottom"]
            boxes.append([[x0, y0], [x1, y0], [x1, y1], [x0, y1]])
            texts.append(w["text"])
        return scan_ocr.lines_to_words(boxes, texts, 1.0)

    return ocr_page_words


@pytest.mark.asyncio
class TestScannedPages:
    async def test_scanned_statement_is_ocrd_and_validated(self, tmp_path, monkeypatch):
        native, expected = _statement(tmp_path)
        scan = tmp_path / "scan.pdf"
        scan.write_bytes(_pdf([[], []]))  # same statement, no text layer
        monkeypatch.setattr(scan_ocr, "is_available", lambda: True)
        monkeypatch.setattr(scan_ocr, "ocr_page_words", _fake_ocr_from(native))
        monkeypatch.setattr(ocr_service.settings, "OCR_LLM_POLICY", "local_only")
        monkeypatch.setattr(ocr_service.settings, "LOCAL_LLM_URL", "")

        progress: list[int] = []

        async def on_progress(n):
            progress.append(n)

        rows = await process_pdf(str(scan), "bca", 2026, on_progress=on_progress)
        data = rows
        want = expected[1] + expected[2]
        assert len(data) == len(want)
        for got, exp in zip(data, want):
            assert (got["debit"], got["kredit"], got["saldo"]) == (exp["debit"], exp["kredit"], exp["saldo"])
        assert {r["source"] for r in rows} == {"ocr"}
        assert progress == sorted(progress) and progress[-1] == 2

    async def test_failed_scan_page_is_escalated_with_ocr_text(self, tmp_path, monkeypatch):
        native, expected = _statement(tmp_path, corrupt_page2_row=4)
        scan = tmp_path / "scan.pdf"
        scan.write_bytes(_pdf([[], []]))
        monkeypatch.setattr(scan_ocr, "is_available", lambda: True)
        monkeypatch.setattr(scan_ocr, "ocr_page_words", _fake_ocr_from(native))
        monkeypatch.setattr(ocr_service.settings, "OCR_LLM_POLICY", "local_first")
        monkeypatch.setattr(ocr_service.settings, "LOCAL_LLM_URL", "")
        seen: list[tuple[int, str]] = []

        async def fake_structure_pages(pages, *args, **kwargs):
            seen.extend(pages)
            return [([n for n, _ in pages], [])]

        monkeypatch.setattr(llm_ocr_service, "structure_pages", fake_structure_pages)
        await process_pdf(str(scan), "bca", 2026)
        assert [n for n, _ in seen] == [2]
        assert "TARIK TUNAI ATM" in seen[0][1]  # the LLM gets the OCR text, not an empty page


class TestLinesToWords:
    def test_splits_line_boxes_into_positioned_words(self):
        words = scan_ocr.lines_to_words(
            [[[100, 50], [400, 50], [400, 70], [100, 70]]], ["BI-FAST DB 10,025,000.00"], 0.5
        )
        assert [w["text"] for w in words] == ["BI-FAST", "DB", "10,025,000.00"]
        assert words[0]["x0"] == pytest.approx(50)
        assert words[-1]["x1"] == pytest.approx(200)
        assert words[0]["x1"] < words[1]["x0"] < words[2]["x0"]
        assert all(w["top"] == pytest.approx(30) for w in words)

    def test_deskew_puts_one_row_on_one_line(self):
        import math

        slope = math.tan(math.radians(2))  # scan rotated by 2°
        boxes, texts = [], []
        for row in range(6):
            y = 100 + 40 * row
            for x0, text in ((40, f"0{row + 1}/01"), (300, "TRANSFER MASUK"), (1500, "1,000.00")):
                x1 = x0 + 150
                boxes.append([[x0, y + x0 * slope], [x1, y + x1 * slope],
                              [x1, y + 20 + x1 * slope], [x0, y + 20 + x0 * slope]])
                texts.append(text)
        words = scan_ocr.lines_to_words(boxes, texts, 1.0)
        lines = ocr_service._group_lines(words)
        assert len(lines) == 6
        assert all(len(line) == 4 for line in lines)


class TestSplitRowLayout:
    def test_bni_date_and_amounts_on_separate_lines(self, tmp_path):
        """BNI (2026): '30 Sep 2026  Lainnya' / '+4,701  107,199,320' / '23:59:59 WIB  Bunga'."""
        lines = [
            [(40, "Tanggal"), (70, "&"), (80, "Waktu"), (120, "Rincian"), (160, "Transaksi"),
             (380, "Nominal"), (420, "(IDR)"), (500, "Saldo"), (530, "(IDR)")],
            [(120, "Saldo Awal"), (500, "107,194,619")],
        ]
        saldo = 107_194_619
        expected = []
        for amount, label in ((4_701, "Bunga"), (-941, "Pajak"), (-11_000, "Biaya Admin")):
            saldo += amount
            sign = "+" if amount > 0 else "-"
            lines += [
                [(40, "30 Sep 2026"), (120, "Lainnya")],
                [(400, f"{sign}{abs(amount):,}"), (500, f"{saldo:,}")],
                [(40, "23:59:59 WIB"), (120, label)],
            ]
            expected.append((Decimal(abs(amount)) if amount < 0 else None,
                             Decimal(amount) if amount > 0 else None, Decimal(saldo), label))
        path = tmp_path / "bni.pdf"
        path.write_bytes(_pdf([lines]))

        rows = parse_pages(str(path), "bni", 2026)[0].rows
        assert rows[0]["keterangan"] == "SALDO AWAL" and rows[0]["saldo"] == Decimal(107_194_619)
        assert rows[0]["tanggal"] == date(2026, 9, 30)  # taken from the first transaction
        data = rows[1:]
        assert len(data) == 3
        for got, (debit, kredit, saldo_, label) in zip(data, expected):
            assert got["tanggal"] == date(2026, 9, 30)
            assert (got["debit"], got["kredit"], got["saldo"]) == (debit, kredit, saldo_)
            assert got["keterangan"] == f"Lainnya {label}"
        assert evaluate_pages(parse_pages(str(path), "bni", 2026), 1.0) == {}


def test_opening_row_restarts_the_balance_chain():
    from app.services.balance_check import check_running_balance

    rows = [  # October first, then September: each period opens with its own SALDO AWAL
        {"keterangan": "SALDO AWAL", "saldo": Decimal(1000)},
        {"keterangan": "Bunga", "kredit": Decimal(10), "saldo": Decimal(1010)},
        {"keterangan": "SALDO AWAL", "saldo": Decimal(500)},
        {"keterangan": "Pajak", "debit": Decimal(5), "saldo": Decimal(495)},
        {"keterangan": "Admin", "debit": Decimal(5), "saldo": Decimal(400)},  # misread
    ]
    assert check_running_balance(rows, 1) == [None, True, None, True, False]
