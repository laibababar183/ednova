"""In-process polling scheduler (FR-011, CON-06: API polling in the initial release; TBD-01 decided values).

APScheduler runs inside the FastAPI process:
- every 5 minutes: sync courses whose SYNC_INTERVAL_MINUTES (30) has passed since their last attempt
- every 60 minutes: retry pending account-data deletions (FR-004)
Disabled with SYNC_ENABLED=false (tests keep it off). Run one backend instance, or the
per-course lease in sync_service stops two instances from syncing the same course at once.
"""

from datetime import timedelta

from apscheduler.schedulers.background import BackgroundScheduler
from fastapi import FastAPI

from app.core.db import utcnow
from app.integrations.google_client import HttpGoogleClient
from app.integrations.vector_store import build_vector_store
from app.workers.jobs import run_scheduled_deletion_retry, run_scheduled_sync

SYNC_TICK_MINUTES = 5
DELETION_RETRY_MINUTES = 60
FIRST_RUN_DELAY = timedelta(seconds=30)


def _store_for(app: FastAPI):
    """App ka cached vector store, na ho to bana kar cache karta hai (keys na hon to ServiceNotConfigured)."""
    store = getattr(app.state, "vector_store", None)
    if store is None:
        store = build_vector_store(app.state.settings)
        app.state.vector_store = store
    return store


def sync_tick(app: FastAPI) -> None:
    """Scheduler ka sync job: asli Google aur Pinecone clients ke saath polling cycle."""
    settings = app.state.settings
    run_scheduled_sync(app.state.db, settings, lambda: HttpGoogleClient(settings), lambda: _store_for(app))


def deletion_tick(app: FastAPI) -> None:
    """Scheduler ka deletion-retry job."""
    run_scheduled_deletion_retry(app.state.db, lambda: _store_for(app))


def start_scheduler(app: FastAPI) -> BackgroundScheduler | None:
    """SYNC_ENABLED ho to scheduler shuru karta hai aur lautata hai; warna None."""
    if not app.state.settings.sync_enabled:
        return None
    scheduler = BackgroundScheduler(timezone="UTC")
    first_run = utcnow() + FIRST_RUN_DELAY
    common = {"max_instances": 1, "coalesce": True, "replace_existing": True}
    scheduler.add_job(
        sync_tick, "interval", minutes=SYNC_TICK_MINUTES, args=[app], id="kb_sync", next_run_time=first_run, **common
    )
    scheduler.add_job(
        deletion_tick,
        "interval",
        minutes=DELETION_RETRY_MINUTES,
        args=[app],
        id="deletion_retry",
        next_run_time=first_run,
        **common,
    )
    scheduler.start()
    return scheduler


def stop_scheduler(scheduler: BackgroundScheduler | None) -> None:
    """Server band hote waqt scheduler rokta hai (chalta hua job khatam hone ka intezar nahi)."""
    if scheduler is not None and scheduler.running:
        scheduler.shutdown(wait=False)
