"""India Standard Time, defined once for every package.

Indian markets keep IST all year, so a fixed +05:30 offset is exact.
"""

from __future__ import annotations

from datetime import timedelta, timezone

IST = timezone(timedelta(hours=5, minutes=30))

__all__ = ["IST"]
