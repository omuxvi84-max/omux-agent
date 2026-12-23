"""Celery task worker entrypoint for OMUX Agent."""

from __future__ import annotations

import sys
from pathlib import Path

# Monorepo layout: the shared Python application lives under backend/.
BACKEND_DIR = Path(__file__).resolve().parents[2] / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.core.celery import celery_app  # noqa: E402


def main() -> None:
    """Start the Celery worker consuming tasks from the configured broker."""
    celery_app.worker_main(["worker", "--loglevel=INFO", "--hostname=omux-task-worker@%h"])


if __name__ == "__main__":
    main()
