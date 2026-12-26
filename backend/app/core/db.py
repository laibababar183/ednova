"""MongoDB connection and indexes (SRS 4.4 data design, NFR-09 data integrity)."""

import logging
from datetime import UTC, datetime

from pymongo import ASCENDING, MongoClient
from pymongo.database import Database

from app.core.config import Settings

logger = logging.getLogger("ednova")

# TTL values for short-lived records
LOGIN_ATTEMPT_TTL_SECONDS = 15 * 60
OAUTH_LOGIN_CODE_TTL_SECONDS = 2 * 60
SYNC_RUN_TTL_SECONDS = 30 * 24 * 60 * 60
RATE_LIMIT_TTL_SECONDS = 120
EXTENSION_CODE_TTL_SECONDS = 2 * 60


def create_database(settings: Settings) -> Database:
    """Settings se MongoDB database handle banata hai. MongoClient pehli query tak connect nahi karta."""
    client: MongoClient = MongoClient(settings.mongodb_uri, tz_aware=True, serverSelectionTimeoutMS=5000)
    return client[settings.mongodb_db]


def ensure_indexes(db: Database) -> None:
    """Zaroori unique aur TTL indexes banata hai (SRS 4.4: identity aur external IDs par unique index)."""
    db.users.create_index("email", unique=True)
    db.users.create_index("google_sub", unique=True, sparse=True)
    db.google_connections.create_index("user_id", unique=True)
    db.courses.create_index([("user_id", ASCENDING), ("gcr_course_id", ASCENDING)], unique=True)
    db.login_attempts.create_index("key")
    db.login_attempts.create_index("created_at", expireAfterSeconds=LOGIN_ATTEMPT_TTL_SECONDS)
    db.oauth_login_codes.create_index("code_hash", unique=True)
    db.oauth_login_codes.create_index("created_at", expireAfterSeconds=OAUTH_LOGIN_CODE_TTL_SECONDS)
    # M-07: website -> extension sign-in codes (ek-baar, 2 minute)
    db.extension_login_codes.create_index("code_hash", unique=True)
    db.extension_login_codes.create_index("user_id")
    db.extension_login_codes.create_index("created_at", expireAfterSeconds=EXTENSION_CODE_TTL_SECONDS)
    # M-03 (SRS 4.4 Document): source/version key par index taake incremental sync idempotent rahe
    db.documents.create_index([("course_id", ASCENDING), ("source_key", ASCENDING)], unique=True)
    db.documents.create_index("user_id")
    db.sync_runs.create_index("course_id")
    db.sync_runs.create_index("started_at", expireAfterSeconds=SYNC_RUN_TTL_SECONDS)
    db.deletion_jobs.create_index("status")
    # M-01 (SRS 4.4 ChatSession/ChatMessage): user + course scoped, chronological retrieval
    db.chat_sessions.create_index([("user_id", ASCENDING), ("course_id", ASCENDING), ("updated_at", ASCENDING)])
    db.chat_messages.create_index([("session_id", ASCENDING), ("created_at", ASCENDING)])
    db.chat_messages.create_index([("user_id", ASCENDING), ("course_id", ASCENDING), ("created_at", ASCENDING)])
    db.rate_limits.create_index("created_at", expireAfterSeconds=RATE_LIMIT_TTL_SECONDS)
    # M-01 study tools (SRS 4.4 QuizAttempt; quizzes/notes are saved per user + course)
    db.quizzes.create_index([("user_id", ASCENDING), ("course_id", ASCENDING), ("created_at", ASCENDING)])
    db.quiz_attempts.create_index([("user_id", ASCENDING), ("course_id", ASCENDING), ("attempted_at", ASCENDING)])
    db.quiz_attempts.create_index("quiz_id")
    db.study_notes.create_index([("user_id", ASCENDING), ("course_id", ASCENDING), ("created_at", ASCENDING)])
    # M-04 meetings (SRS 4.4 Meeting): unique share token, host lookups, participant records (FR-021)
    db.meetings.create_index("link_token", unique=True)
    db.meetings.create_index("host_user_id")
    db.meetings.create_index("participants.user_id")
    # M-08: assignment status (FR-032) aur performance snapshots (FR-035)
    db.assignments.create_index([("course_id", ASCENDING), ("coursework_id", ASCENDING)], unique=True)
    db.assignments.create_index("user_id")
    db.performance_snapshots.create_index([("user_id", ASCENDING), ("course_id", ASCENDING)], unique=True)


def try_ensure_indexes(db: Database) -> None:
    """Startup par indexes banane ki koshish; Mongo band ho to app crash nahi hoti, sirf error log hota hai."""
    try:
        ensure_indexes(db)
    except Exception as exc:  # noqa: BLE001 - startup must survive a missing database
        logger.error("Could not create MongoDB indexes: %s", type(exc).__name__)


def utcnow() -> datetime:
    """Abhi ka waqt UTC timezone ke saath deta hai."""
    return datetime.now(UTC)


def as_utc(value: datetime) -> datetime:
    """Naive datetime ko UTC maan leta hai, takay comparisons hamesha sahi hon."""
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
