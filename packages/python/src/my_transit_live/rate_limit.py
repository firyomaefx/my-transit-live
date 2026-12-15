"""Async serialized rate limiter shared by HTTP consumers."""

from __future__ import annotations

import asyncio
import time
from collections.abc import Awaitable, Callable


class AsyncRateLimiter:
    """Enforce a minimum interval between request starts.

    The lock serializes callers so concurrent tasks cannot burst past the budget.
    ``clock`` and ``sleep`` are injectable for deterministic tests.
    """

    def __init__(
        self,
        min_interval_seconds: float,
        *,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        if min_interval_seconds < 0:
            raise ValueError("min_interval_seconds cannot be negative")
        self._interval = float(min_interval_seconds)
        self._clock = clock
        self._sleep = sleep
        self._lock = asyncio.Lock()
        self._last_request: float | None = None
        self._backoff_until = 0.0

    async def wait(self) -> None:
        async with self._lock:
            now = self._clock()
            target = max(
                (self._last_request + self._interval) if self._last_request is not None else now,
                self._backoff_until,
            )
            if target > now:
                await self._sleep(target - now)
            self._last_request = max(self._clock(), target)

    def defer(self, seconds: float) -> None:
        """Block future requests until now + seconds after a 429/Retry-After response."""
        if seconds > 0:
            self._backoff_until = max(self._backoff_until, self._clock() + seconds)
