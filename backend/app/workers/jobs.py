"""Background jobs: polling sync, initial/manual sync and deletion retry (FR-011, UC-08 trigger, FR-004, NFR-03).

Jobs never raise: every failure is logged (no secrets) so the scheduler and request threads keep running.
Clients are built by factories so tests can pass fakes and real runs build Google/Pinecone clients.
"""

import logging
from collections.abc import Callable

from bson import ObjectId
from pymongo.database import Database

from app.core.config import Settings
from app.core.errors import ServiceNotConfigured
from app.integrations.google_client import GoogleClient
from app.integrations.vector_store import VectorStore
from app.services import account_deletion, sync_service

logger = logging.getLogger("ednova")

GoogleFactory = Callable[[], GoogleClient]
StoreFactory = Callable[[], VectorStore]


def sync_user_in_background(
    db: Database,
    settings: Settings,
    google: GoogleClient,
    store: VectorStore,
    user_id: ObjectId,
    course_ids: list[ObjectId] | None = None,
) -> None:
    """Initial (connect ke baad) ya manual sync; har nateeja course status mein likha jata hai, error log hota hai."""
    try:
        results = sync_service.sync_user_courses(db, settings, google, store, user_id, course_ids)
        logger.info("Background sync finished for %d course(s)", len(results))
    except Exception:  # noqa: BLE001 - background task must not crash the server
        logger.exception("Background sync crashed")


def run_scheduled_sync(
    db: Database, settings: Settings, google_factory: GoogleFactory, store_factory: StoreFactory
) -> dict[str, int] | None:
    """FR-011 polling tick: Google/Pinecone keys na hon to chup chaap skip (None), warna due courses sync."""
    try:
        google, store = google_factory(), store_factory()
    except ServiceNotConfigured as exc:
        logger.info("Scheduled sync skipped: %s not configured", exc.extra.get("service"))
        return None
    try:
        summary = sync_service.run_sync_cycle(db, settings, google, store)
    except Exception:  # noqa: BLE001 - e.g. database down; next tick tries again
        logger.exception("Scheduled sync cycle crashed")
        return None
    if summary["courses"]:
        logger.info("Scheduled sync: %s", summary)
    return summary


def run_scheduled_deletion_retry(db: Database, store_factory: StoreFactory) -> int | None:
    """FR-004/SEC-09: pending deletion jobs dobara chalata hai; Pinecone na ho to bhi baqi steps chalte hain."""
    try:
        store: VectorStore | None = store_factory()
    except ServiceNotConfigured:
        store = None
    try:
        return account_deletion.retry_deletion_jobs(db, store)
    except Exception:  # noqa: BLE001
        logger.exception("Deletion retry crashed")
        return None
