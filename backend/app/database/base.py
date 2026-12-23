"""Declarative base for future SQLAlchemy ORM models."""

from __future__ import annotations

from sqlalchemy.orm import DeclarativeBase


class Base(DeclarativeBase):
    """Metadata root shared by backend models and Alembic autogeneration."""
