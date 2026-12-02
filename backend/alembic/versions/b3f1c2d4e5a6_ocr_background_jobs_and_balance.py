"""ocr background jobs and running-balance validation

Revision ID: b3f1c2d4e5a6
Revises: 71ab6abff0c9
Create Date: 2026-12-01 10:00:00
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "b3f1c2d4e5a6"
down_revision: Union[str, None] = "71ab6abff0c9"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("ocr_jobs", sa.Column("ai_model", sa.String(length=20), nullable=False, server_default="claude"))
    op.add_column("ocr_jobs", sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"))
    op.add_column("ocr_jobs", sa.Column("started_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("ocr_jobs", sa.Column("heartbeat_at", sa.DateTime(timezone=True), nullable=True))
    op.create_index("ix_ocr_jobs_status_created_at", "ocr_jobs", ["status", "created_at"])

    op.add_column("ocr_results", sa.Column("source", sa.String(length=20), nullable=True))
    op.add_column("ocr_results", sa.Column("balance_ok", sa.Boolean(), nullable=True))

    # Jobs left "processing" by the old synchronous endpoint were abandoned mid-request
    # (closed tab / timeout). Don't let the new worker silently re-run them months later.
    op.execute(
        "UPDATE ocr_jobs SET status = 'failed', "
        "error_message = 'Proses terhenti sebelum selesai. Silakan scan ulang.' "
        "WHERE status IN ('processing', 'queued')"
    )


def downgrade() -> None:
    op.drop_column("ocr_results", "balance_ok")
    op.drop_column("ocr_results", "source")
    op.drop_index("ix_ocr_jobs_status_created_at", table_name="ocr_jobs")
    op.drop_column("ocr_jobs", "heartbeat_at")
    op.drop_column("ocr_jobs", "started_at")
    op.drop_column("ocr_jobs", "attempts")
    op.drop_column("ocr_jobs", "ai_model")
