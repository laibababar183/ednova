"""EDNOVA FastAPI entry point: the shared backend for the website and the extension (SRS 4.2)."""

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.routes.health import router as health_router
from app.core.config import Settings, get_settings
from app.core.errors import (
    CORRELATION_HEADER,
    CorrelationIdMiddleware,
    unhandled_exception_handler,
)


def create_app(settings: Settings | None = None) -> FastAPI:
    """FastAPI app banata hai: CORS, correlation ID, generic error handler aur routes (CI-01, NFR-11)."""
    settings = settings or get_settings()
    app = FastAPI(title="EDNOVA API", version="0.1.0")
    app.state.settings = settings

    app.add_middleware(CorrelationIdMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=[CORRELATION_HEADER],
    )
    app.add_exception_handler(Exception, unhandled_exception_handler)

    app.include_router(health_router)
    return app


app = create_app()
