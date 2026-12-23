"""Tests for SQLAlchemy engine, sessions, and database health checks."""

from __future__ import annotations

from typing import Annotated

from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.database.session import Database, get_session


def test_database_health_and_session_on_working_engine() -> None:
    database = Database("sqlite+pysqlite:///:memory:")
    try:
        assert database.check_health() is True
        with database.session() as session:
            assert session.execute(text("SELECT 1")).scalar_one() == 1
    finally:
        database.dispose()


def test_database_health_returns_false_for_unreachable_engine() -> None:
    database = Database("sqlite+pysqlite:////nonexistent-omux-dir/unreachable.sqlite")
    try:
        assert database.check_health() is False
    finally:
        database.dispose()


def test_get_session_dependency_yields_working_session() -> None:
    database = Database("sqlite+pysqlite:///:memory:")
    app = FastAPI()
    app.state.database = database

    @app.get("/probe")
    def probe(session: Annotated[Session, Depends(get_session)]) -> dict[str, int]:
        return {"result": session.execute(text("SELECT 42")).scalar_one()}

    try:
        with TestClient(app) as client:
            assert client.get("/probe").json() == {"result": 42}
    finally:
        database.dispose()
