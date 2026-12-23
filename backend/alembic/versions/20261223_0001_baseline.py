"""Baseline revision initializing Alembic version tracking.

No domain tables are created here; persistence models belong to later steps.

Revision ID: 0001_baseline
Revises:
"""

from __future__ import annotations

from collections.abc import Sequence

revision: str = "0001_baseline"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Establish migration history without introducing domain schemas."""


def downgrade() -> None:
    """No schema objects were created by the baseline revision."""
