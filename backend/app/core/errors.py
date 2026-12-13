"""Correlation IDs and consistent error responses (NFR-11, SEC-04, SEC-08)."""

import logging
import re
import uuid

from fastapi import Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.responses import Response

logger = logging.getLogger("ednova")

CORRELATION_HEADER = "X-Correlation-ID"
_VALID_CORRELATION_ID = re.compile(r"^[A-Za-z0-9-]{1,64}$")


class AppError(Exception):
    """Expected error jo user ko safe, actionable message ke saath dikhana hai (NFR-11).

    `error` ek stable machine code hai (jaise "email_taken"); `message` user ke liye hai.
    """

    def __init__(self, status_code: int, error: str, message: str, extra: dict | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.error = error
        self.message = message
        self.extra = extra or {}


class ServiceNotConfigured(AppError):
    """Jab kisi feature ki key .env mein set na ho; 503 deta hai, crash nahi (NFR-11)."""

    def __init__(self, service: str) -> None:
        super().__init__(
            503,
            "service_not_configured",
            f"The {service} service is not configured yet.",
            {"service": service},
        )


def resolve_correlation_id(incoming: str | None) -> str:
    """Client ki bheji hui ID sirf tab use karta hai jab wo safe format mein ho, warna nayi ID banata hai (SEC-08)."""
    if incoming and _VALID_CORRELATION_ID.match(incoming):
        return incoming
    return uuid.uuid4().hex


def _correlation_id(request: Request) -> str:
    """Request state se correlation ID nikalta hai, na mile to nayi banata hai."""
    return getattr(request.state, "correlation_id", None) or uuid.uuid4().hex


class CorrelationIdMiddleware(BaseHTTPMiddleware):
    """Har request ko correlation ID deta hai aur response header mein wapas bhejta hai (SEC-04, SEC-08)."""

    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        """Request state mein ID rakhta hai, phir response par header lagata hai."""
        correlation_id = resolve_correlation_id(request.headers.get(CORRELATION_HEADER))
        request.state.correlation_id = correlation_id
        response = await call_next(request)
        response.headers[CORRELATION_HEADER] = correlation_id
        return response


async def app_error_handler(request: Request, exc: AppError) -> JSONResponse:
    """AppError ko ek jaisi JSON shape mein badalta hai: error, message, correlation_id (NFR-11)."""
    correlation_id = _correlation_id(request)
    return JSONResponse(
        status_code=exc.status_code,
        content={"error": exc.error, "message": exc.message, **exc.extra, "correlation_id": correlation_id},
        headers={CORRELATION_HEADER: correlation_id},
    )


async def validation_error_handler(request: Request, exc: RequestValidationError) -> JSONResponse:
    """Invalid input par 400 deta hai (SRS 5.3) aur sirf field ka naam aur wajah batata hai.

    FastAPI ka default 422 user ka input wapas dikhata hai (password bhi); ye nahi dikhata (NFR-04).
    """
    fields = [
        {"field": ".".join(str(part) for part in error["loc"][1:]) or "body", "message": error["msg"]}
        for error in exc.errors()
    ]
    return await app_error_handler(
        request,
        AppError(400, "validation_error", "Please check the highlighted fields.", {"fields": fields}),
    )


async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    """Unexpected error par user ko generic jawab deta hai.

    Stack trace sirf server log mein jata hai, response mein nahi (NFR-11, SEC-08).
    """
    correlation_id = _correlation_id(request)
    logger.error("Unhandled error [correlation_id=%s]", correlation_id, exc_info=exc)
    return JSONResponse(
        status_code=500,
        content={
            "error": "internal_error",
            "message": "Something went wrong. Please try again.",
            "correlation_id": correlation_id,
        },
        headers={CORRELATION_HEADER: correlation_id},
    )
