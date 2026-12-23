"""Redis client lifecycle and health checks."""

from __future__ import annotations

import logging

from redis import Redis

logger = logging.getLogger(__name__)


class RedisClient:
    """Thin Redis client wrapper with bounded timeouts and safe health checks."""

    def __init__(self, url: str) -> None:
        self._client: Redis = Redis.from_url(
            url,
            decode_responses=True,
            socket_connect_timeout=2,
            socket_timeout=2,
            health_check_interval=30,
        )

    @property
    def client(self) -> Redis:
        return self._client

    def check_health(self) -> bool:
        """Ping Redis; return False instead of raising on failure."""
        try:
            return bool(self._client.ping())
        except Exception:
            # Avoid logging exception text, which may include connection details.
            logger.warning("redis_health_check_failed")
            return False

    def close(self) -> None:
        """Close the connection pool during application shutdown."""
        self._client.close()
