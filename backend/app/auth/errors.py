"""Authentication and Supabase Auth error types."""

from __future__ import annotations


class AuthError(Exception):
    """Failure to verify or authorize a credential; reason is safe to log."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


class SupabaseAuthError(Exception):
    """Upstream GoTrue API failure with a mapped HTTP status and sanitized message."""

    def __init__(self, status_code: int, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.message = message
