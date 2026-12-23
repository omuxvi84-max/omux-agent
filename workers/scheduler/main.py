"""Celery Beat scheduler entrypoint for OMUX Agent."""

from __future__ import annotations

import os
import sys
from pathlib import Path

# Monorepo layout: the shared Python application lives under backend/.
BACKEND_DIR = Path(__file__).resolve().parents[2] / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.core.celery import celery_app  # noqa: E402


def main() -> None:
    """Start Celery Beat; schedule state is kept outside the repository by default."""
    schedule_file = os.environ.get("CELERY_BEAT_SCHEDULE_FILE", "/tmp/omux-celerybeat-schedule")
    celery_app.start(["beat", "--loglevel=INFO", "-s", schedule_file])


if __name__ == "__main__":
    main()
