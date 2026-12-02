"""Running-balance validation for bank statement rows.

Every bank statement carries its own checksum: each saldo must equal the previous
saldo plus kredit minus debit. Unlike a "fields are filled" check, this catches
misread digits on the exact row where they happen.
"""

import re
from decimal import Decimal
from typing import Any, Protocol

# An opening-balance row starts a new chain: statements that bundle several
# periods (e.g. BNI's monthly reports, newest first) restart the saldo per period.
OPENING_BALANCE = re.compile(
    r"\b(saldo awal|opening balance|beginning balance|saldo sebelumnya)\b", re.IGNORECASE
)


def is_opening_row(row: Any) -> bool:
    return bool(OPENING_BALANCE.search(_get(row, "keterangan") or "")) and not (
        _num(_get(row, "debit")) or _num(_get(row, "kredit"))
    )


class _RowLike(Protocol):
    debit: Any
    kredit: Any
    saldo: Any


def _num(val: Any) -> Decimal | None:
    if val is None or val == "":
        return None
    if isinstance(val, Decimal):
        return val
    try:
        return Decimal(str(val))
    except Exception:
        return None


def _get(row: Any, field: str) -> Any:
    return row.get(field) if isinstance(row, dict) else getattr(row, field, None)


def check_running_balance(rows: list[Any], tolerance: Decimal | float = Decimal("1")) -> list[bool | None]:
    """Return one verdict per row, in the given (statement) order.

    True  — saldo equals last known saldo + kredit − debit (within tolerance)
    False — mismatch: this row (or a movement since the last saldo) was misread
    None  — not checkable: row has no saldo, or there is no earlier saldo to compare to

    Banks that print saldo only on some rows (e.g. once per day) are supported:
    movements on rows without saldo are accumulated until the next printed saldo.
    After a mismatch the printed saldo is trusted again, so one bad row does not
    cascade into every row after it. An opening-balance row is never compared,
    only re-anchors (see OPENING_BALANCE).
    """
    tol = _num(tolerance) or Decimal("0")
    verdicts: list[bool | None] = []
    running: Decimal | None = None  # expected saldo after the latest row

    for row in rows:
        debit = _num(_get(row, "debit")) or Decimal("0")
        kredit = _num(_get(row, "kredit")) or Decimal("0")
        saldo = _num(_get(row, "saldo"))

        if running is not None:
            running = running + kredit - debit

        if saldo is None:
            verdicts.append(None)
            continue

        if running is None or is_opening_row(row):
            verdicts.append(None)  # an anchor (SALDO AWAL) — nothing to compare it with
        else:
            verdicts.append(abs(running - saldo) <= tol)
        running = saldo  # re-anchor on the printed saldo

    return verdicts


def summarize(verdicts: list[bool | None]) -> dict[str, int]:
    return {
        "ok": sum(1 for v in verdicts if v is True),
        "mismatch": sum(1 for v in verdicts if v is False),
        "unchecked": sum(1 for v in verdicts if v is None),
    }
