"""EDNOVA FastAPI entry point: the shared backend for the website and the extension (SRS 4.2)."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from pymongo.database import Database

from app.api.routes.account import router as account_router
from app.api.routes.auth import router as auth_router
from app.api.routes.chat import router as chat_router
from app.api.routes.courses import router as courses_router
from app.api.routes.google import router as google_router
from app.api.routes.health import router as health_router
from app.api.routes.meetings import router as meetings_router
from app.api.routes.performance import router as performance_router
from app.api.routes.settings import router as settings_router
from app.api.routes.study import router as study_router
from app.api.routes.sync import router as sync_router
from app.core.config import Settings, get_settings
from app.core.db import create_database, try_ensure_indexes
from app.core.errors import (
    CORRELATION_HEADER,
    AppError,
    CorrelationIdMiddleware,
    app_error_handler,
    unhandled_exception_handler,
    validation_error_handler,
)
from app.services.signaling import MeetingHub
from app.workers.scheduler import start_scheduler, stop_scheduler


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Server start par MongoDB indexes (SRS 4.4) aur polling scheduler (FR-011); band hote waqt scheduler stop."""
    try_ensure_indexes(app.state.db)
    scheduler = start_scheduler(app)
    try:
        yield
    finally:
        stop_scheduler(scheduler)


def create_app(settings: Settings | None = None, db: Database | None = None) -> FastAPI:
    """FastAPI app banata hai: CORS, correlation ID, error handlers, DB aur routes (CI-01, NFR-11).

    Tests apni settings aur mongomock database de sakte hain.
    """
    settings = settings or get_settings()
    app = FastAPI(title="EDNOVA API", version="0.1.0", lifespan=lifespan)
    app.state.settings = settings
    app.state.db = db if db is not None else create_database(settings)
    # M-04 signaling rooms (in memory, one backend process; TBD-04)
    app.state.meeting_hub = MeetingHub()

    app.add_middleware(CorrelationIdMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=[CORRELATION_HEADER],
    )
    app.add_exception_handler(AppError, app_error_handler)
    app.add_exception_handler(RequestValidationError, validation_error_handler)
    app.add_exception_handler(Exception, unhandled_exception_handler)

    app.include_router(health_router)
    app.include_router(auth_router)
    app.include_router(google_router)
    app.include_router(courses_router)
    app.include_router(sync_router)
    app.include_router(chat_router)
    app.include_router(study_router)
    app.include_router(settings_router)
    app.include_router(account_router)
    app.include_router(meetings_router)
    app.include_router(performance_router)
    return app


app = create_app()
