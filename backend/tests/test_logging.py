"""Tests for structured logging redaction rules."""

from __future__ import annotations

import json
import logging

from app.core.logging import JsonFormatter


def test_json_formatter_redacts_credentials_but_keeps_usage_counts() -> None:
    record = logging.LogRecord(
        name="app.test",
        level=logging.INFO,
        pathname=__file__,
        lineno=1,
        msg="ai_completion",
        args=(),
        exc_info=None,
    )
    record.access_token = "secret-access-value"  # type: ignore[attr-defined]
    record.api_key = "secret-api-value"  # type: ignore[attr-defined]
    record.nested = {"refresh_token": "secret-refresh-value"}  # type: ignore[attr-defined]
    record.prompt_tokens = 12  # type: ignore[attr-defined]
    record.total_tokens = 20  # type: ignore[attr-defined]

    payload = json.loads(JsonFormatter().format(record))
    assert payload["message"] == "ai_completion"
    assert payload["extra"]["access_token"] == "***"
    assert payload["extra"]["api_key"] == "***"
    assert payload["extra"]["nested"]["refresh_token"] == "***"
    assert payload["extra"]["prompt_tokens"] == 12
    assert payload["extra"]["total_tokens"] == 20
    assert "secret-access-value" not in json.dumps(payload)
