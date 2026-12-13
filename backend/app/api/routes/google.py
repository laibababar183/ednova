"""Google Classroom connection endpoints (API-03, API-04, FR-002, UC-03)."""

from typing import Annotated

from fastapi import APIRouter, Depends, Request
from fastapi.responses import RedirectResponse

from app.core.deps import CurrentUser, DbDep, SettingsDep
from app.integrations.google_client import GoogleClient, get_google_client
from app.models.google import ConnectUrlResponse
from app.services import google_service

router = APIRouter(prefix="/api/google", tags=["google"])

GoogleDep = Annotated[GoogleClient, Depends(get_google_client)]


@router.get("/connect")
def connect(user: CurrentUser, settings: SettingsDep, client: GoogleDep) -> ConnectUrlResponse:
    """API-03: consent URL JSON mein deta hai (browser redirect par Authorization header nahi jata)."""
    return ConnectUrlResponse(url=google_service.build_connect_url(user, settings, client))


@router.get("/callback")
def callback(
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    client: GoogleDep,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
) -> RedirectResponse:
    """API-04: Google yahan wapas bhejta hai; hum website ke /auth/google page par redirect karte hain."""
    target = google_service.handle_callback(
        db,
        settings,
        client,
        code=code,
        state=state,
        error=error,
        nonce_cookie=request.cookies.get(google_service.NONCE_COOKIE),
    )
    response = RedirectResponse(target, status_code=302)
    response.delete_cookie(google_service.NONCE_COOKIE, path="/api")
    return response
