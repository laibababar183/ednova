"""Correlation IDs and generic error responses (NFR-11, SEC-04, SEC-08)."""

import logging
import re
import uuid

from fastapi import Request
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.responses import Response

logger = logging.getLogger("ednova")

CORRELATION_HEADER = "X-Correlation-ID"
_VALID_CORRELATION_ID = re.compile(r"^[A-Za-z0-9-]{1,64}$")


def resolve_correlation_id(incoming: str | None) -> str:
    """Client ki bheji hui ID sirf tab use karta hai jab wo safe format mein ho, warna nayi ID banata hai (SEC-08)."""
    if incoming and _VALID_CORRELATION_ID.match(incoming):
        return incoming
    return uuid.uuid4().hex


class CorrelationIdMiddleware(BaseHTTPMiddleware):
    """Har request ko correlation ID deta hai aur response header mein wapas bhejta hai (SEC-04, SEC-08)."""

    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        """Request state mein ID rakhta hai, phir response par header lagata hai."""
        correlation_id = resolve_correlation_id(request.headers.get(CORRELATION_HEADER))
        request.state.correlation_id = correlation_id
        response = await call_next(request)
        response.headers[CORRELATION_HEADER] = correlation_id
        return response


async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    """Unexpected error par user ko generic jawab deta hai.

    Stack trace sirf server log mein jata hai, response mein nahi (NFR-11, SEC-08).
    """
    correlation_id = getattr(request.state, "correlation_id", None) or uuid.uuid4().hex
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
