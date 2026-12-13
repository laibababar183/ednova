"""Limits repeated failed sign-ins per email (UC-02 exceptions: "repeated failures are rate-limited")."""

from datetime import timedelta

from pymongo.database import Database

from app.core.db import LOGIN_ATTEMPT_TTL_SECONDS, utcnow
from app.core.errors import AppError

MAX_FAILED_ATTEMPTS = 5
WINDOW = timedelta(seconds=LOGIN_ATTEMPT_TTL_SECONDS)


def ensure_not_locked(db: Database, key: str) -> None:
    """Pichle 15 minute mein 5 ghalat koshishein hon to 429 deta hai."""
    since = utcnow() - WINDOW
    failures = db.login_attempts.count_documents({"key": key, "created_at": {"$gte": since}})
    if failures >= MAX_FAILED_ATTEMPTS:
        raise AppError(
            429,
            "too_many_attempts",
            "Too many failed sign-in attempts. Please wait 15 minutes and try again.",
        )


def record_failure(db: Database, key: str) -> None:
    """Ek ghalat koshish save karta hai; TTL index 15 minute baad isay khud mita deta hai."""
    db.login_attempts.insert_one({"key": key, "created_at": utcnow()})


def clear_failures(db: Database, key: str) -> None:
    """Kamyab login par purani ghalat koshishein mita deta hai."""
    db.login_attempts.delete_many({"key": key})
