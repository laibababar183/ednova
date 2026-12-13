"""Auth endpoints: register, login, Google sign-in and current user (API-01, API-02, FR-001)."""

from typing import Annotated

from fastapi import APIRouter, Depends
from fastapi.responses import RedirectResponse

from app.core.deps import CurrentUser, DbDep, SettingsDep
from app.integrations.google_client import GoogleClient, get_google_client
from app.models.google import GoogleSessionRequest
from app.models.user import AuthResponse, LoginRequest, RegisterRequest, UserOut, user_out
from app.services import auth_service, google_service

router = APIRouter(prefix="/api/auth", tags=["auth"])

GoogleDep = Annotated[GoogleClient, Depends(get_google_client)]


@router.post("/register", status_code=201)
def register(data: RegisterRequest, db: DbDep, settings: SettingsDep) -> AuthResponse:
    """API-01: naya account banata hai aur seedha session deta hai (UC-01 postcondition: user signed in)."""
    user = auth_service.register_user(db, data)
    return auth_service.issue_session(user, settings)


@router.post("/login")
def login(data: LoginRequest, db: DbDep, settings: SettingsDep) -> AuthResponse:
    """API-02: email/password se session token deta hai (UC-02)."""
    user = auth_service.authenticate(db, data)
    return auth_service.issue_session(user, settings)


@router.get("/google/start")
def google_start(settings: SettingsDep, client: GoogleDep) -> RedirectResponse:
    """UC-01 2a / UC-02: "Sign in with Google" shuru karta hai.

    Browser ko nonce cookie milti hai jo callback par check hoti hai (login CSRF se bachao).
    """
    url, nonce = google_service.build_login_url(settings, client)
    response = RedirectResponse(url, status_code=302)
    response.set_cookie(
        google_service.NONCE_COOKIE,
        nonce,
        max_age=int(google_service.STATE_TTL.total_seconds()),
        path="/api",
        httponly=True,
        samesite="lax",
        secure=settings.backend_url.startswith("https://"),
    )
    return response


@router.post("/google/session")
def google_session(data: GoogleSessionRequest, db: DbDep, settings: SettingsDep) -> AuthResponse:
    """Google sign-in ke baad ka ek-baar wala code EDNOVA session token se badalta hai."""
    return google_service.exchange_login_code(db, settings, data.code)


@router.get("/me")
def me(user: CurrentUser) -> UserOut:
    """Signed-in user ki safe info deta hai; dashboard yahi use karta hai (FR-023)."""
    return user_out(user)
