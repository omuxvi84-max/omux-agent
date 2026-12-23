"""SQLAlchemy engine, session lifecycle, and database health checks."""

from __future__ import annotations

import logging
from collections.abc import Iterator
from contextlib import contextmanager

from fastapi import Request
from sqlalchemy import Engine, create_engine, text
from sqlalchemy.orm import Session, sessionmaker

logger = logging.getLogger(__name__)


class Database:
    """Owns the SQLAlchemy engine and scoped session factory for the backend."""

    def __init__(self, dsn: str, *, pool_pre_ping: bool = True, pool_recycle: int = 3600) -> None:
        self._engine: Engine = create_engine(
            dsn,
            pool_pre_ping=pool_pre_ping,
            pool_recycle=pool_recycle,
        )
        self._session_factory = sessionmaker(
            bind=self._engine,
            autoflush=False,
            expire_on_commit=False,
        )

    @property
    def engine(self) -> Engine:
        return self._engine

    @contextmanager
    def session(self) -> Iterator[Session]:
        """Provide a transactional session that is always closed."""
        with self._session_factory() as session:
            yield session

    def check_health(self) -> bool:
        """Execute a lightweight query; return False instead of raising on failure."""
        try:
            with self._engine.connect() as connection:
                connection.execute(text("SELECT 1"))
            return True
        except Exception:
            # Avoid logging exception text, which may include connection details.
            logger.warning("database_health_check_failed")
            return False

    def dispose(self) -> None:
        """Release pooled connections during application shutdown."""
        self._engine.dispose()


def get_session(request: Request) -> Iterator[Session]:
    """FastAPI dependency yielding a request-scoped SQLAlchemy session."""
    database: Database = request.app.state.database
    with database.session() as session:
        yield session
