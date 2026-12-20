"""Per-user request limits backed by MongoDB (API-06 / API-08 "429 Too Many Requests", NFR-02).

One counter document per (bucket, user, minute) with a TTL index, so it works across server processes
and old counters disappear on their own.
"""

from datetime import timedelta

from bson import ObjectId
from pymongo import ReturnDocument
from pymongo.database import Database

from app.core.db import utcnow
from app.core.errors import AppError


def check_rate_limit(db: Database, bucket: str, user_id: ObjectId, limit_per_minute: int) -> None:
    """Is minute mein user ki request ginta hai; had se zyada ho to 429 (retry_after_seconds ke saath)."""
    now = utcnow()
    window = now.replace(second=0, microsecond=0)
    counter = db.rate_limits.find_one_and_update(
        {"_id": f"{bucket}:{user_id}:{window.isoformat()}"},
        {"$inc": {"count": 1}, "$setOnInsert": {"created_at": now}},
        upsert=True,
        return_document=ReturnDocument.AFTER,
    )
    if counter["count"] > limit_per_minute:
        retry_after = int((window + timedelta(minutes=1) - now).total_seconds()) + 1
        raise AppError(
            429,
            "too_many_requests",
            "You are sending requests too quickly. Please wait a moment and try again.",
            {"retry_after_seconds": retry_after},
        )
