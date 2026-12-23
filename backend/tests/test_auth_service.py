"""Tests for user profile and audit data access with user isolation."""

from __future__ import annotations

import uuid

from sqlalchemy import select

from app.auth.service import UserService
from app.database.models import AuditLog, Profile
from tests.conftest import make_sqlite_database


def test_profile_update_is_scoped_to_owner() -> None:
    database = make_sqlite_database()
    alice_id, bob_id = uuid.uuid4(), uuid.uuid4()
    try:
        with database.session() as session:
            session.add_all(
                [
                    Profile(user_id=alice_id, display_name="Alice"),
                    Profile(user_id=bob_id, display_name="Bob"),
                ]
            )
            session.commit()

        with database.session() as session:
            service = UserService(session)
            updated = service.update_profile(
                alice_id, display_name="Alice Updated", username="alice"
            )
            assert updated is not None
            assert updated.display_name == "Alice Updated"
            assert updated.username == "alice"

            bob = service.get_profile(bob_id)
            assert bob is not None
            assert bob.display_name == "Bob"
            assert bob.username is None
    finally:
        database.dispose()


def test_audit_records_are_persisted_without_credentials() -> None:
    database = make_sqlite_database()
    user_id = uuid.uuid4()
    try:
        with database.session() as session:
            UserService(session).record_audit(
                actor_user_id=user_id,
                action="auth.sign_in",
                resource_type="user",
                details={"provider": "supabase"},
            )
        with database.session() as session:
            rows = session.scalars(select(AuditLog)).all()
            assert len(rows) == 1
            assert rows[0].actor_user_id == user_id
            assert rows[0].action == "auth.sign_in"
            assert rows[0].details == {"provider": "supabase"}
    finally:
        database.dispose()
