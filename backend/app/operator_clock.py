"""Operator-entered wall clock for a board with no RTC battery.

The value lives in this process only. A power cycle restarts the process,
which clears it and lets the operator enter the time again.
"""

import threading
from datetime import datetime, timedelta
from typing import Optional

import time


class OperatorClock:
    def __init__(self):
        self._lock = threading.Lock()
        self._anchor_wall: Optional[datetime] = None
        self._anchor_mono: Optional[float] = None

    def is_set(self) -> bool:
        with self._lock:
            return self._anchor_wall is not None

    def now(self) -> Optional[datetime]:
        with self._lock:
            if self._anchor_wall is None or self._anchor_mono is None:
                return None
            elapsed = max(0.0, time.monotonic() - self._anchor_mono)
            return self._anchor_wall + timedelta(seconds=elapsed)

    def status(self) -> dict:
        current = self.now()
        with self._lock:
            anchor = self._anchor_wall
        return {
            "set": anchor is not None,
            "disabled": anchor is not None,
            "anchor": _format_wall(anchor) if anchor is not None else None,
            "now": _format_wall(current) if current is not None else None,
        }

    def set_wall(self, value: str) -> dict:
        wall = parse_operator_datetime(value)
        with self._lock:
            if self._anchor_wall is not None:
                raise RuntimeError("Date and time are already set for this power cycle")
            self._anchor_wall = wall
            self._anchor_mono = time.monotonic()
        return self.status()


def parse_operator_datetime(value: str) -> datetime:
    text = str(value or "").strip()
    if not text:
        raise ValueError("Enter a date and time")
    if text.endswith("Z"):
        text = text[:-1]
    if len(text) > 19 and ("+" in text[10:] or text[10:].find("-") > 0):
        text = text[:19]
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError as exc:
        raise ValueError("Date and time must look like 2026-12-01T22:15") from exc
    return parsed.replace(tzinfo=None, microsecond=0)


def _format_wall(value: Optional[datetime]) -> Optional[str]:
    if value is None:
        return None
    return value.replace(microsecond=0).isoformat()


_clock = OperatorClock()


def get_operator_clock() -> OperatorClock:
    return _clock
