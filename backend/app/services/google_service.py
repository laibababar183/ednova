"""Google sign-in and Classroom connection (FR-001, FR-002, UC-01 2a, UC-03, BR-01, SEC-01)."""

import logging
from collections.abc import Callable
from datetime import timedelta
from urllib.parse import urlencode

from bson import ObjectId
from bson.errors import InvalidId
from pymongo.database import Database
from pymongo.errors import DuplicateKeyError

from app.core.config import Settings
from app.core.db import OAUTH_LOGIN_CODE_TTL_SECONDS, as_utc, utcnow
from app.core.errors import AppError
from app.core.security import (
    InvalidTokenError,
    TokenCipher,
    create_signed_token,
    decode_signed_token,
    hash_code,
    new_one_time_code,
)
from app.integrations.google_client import (
    CLASSROOM_SCOPES,
    COURSES_SCOPE,
    LOGIN_SCOPES,
    GoogleClient,
    GoogleError,
    GoogleProfile,
    GoogleTokens,
)
from app.models.user import AuthResponse, normalize_email
from app.services import course_service
from app.services.auth_service import issue_session, new_user_document

logger = logging.getLogger("ednova")

STATE_PURPOSE = "google_oauth"
STATE_TTL = timedelta(minutes=10)
NONCE_COOKIE = "ednova_oauth_nonce"


def frontend_redirect(settings: Settings, **params: str) -> str:
    """Website ke /auth/google page ka URL banata hai jahan callback ka nateeja dikhaya jata hai."""
    return f"{settings.frontend_url.rstrip('/')}/auth/google?{urlencode(params)}"


def build_connect_url(user: dict, settings: Settings, client: GoogleClient) -> str:
    """API-03: Classroom ki ijazat wala consent URL; state mein signed user ID hoti hai (UC-03 step 2)."""
    state = create_signed_token({"mode": "connect", "sub": str(user["_id"])}, STATE_PURPOSE, STATE_TTL, settings)
    return client.authorization_url(CLASSROOM_SCOPES, state)


def build_login_url(settings: Settings, client: GoogleClient) -> tuple[str, str]:
    """Google sign-in ka URL aur browser cookie ke liye nonce deta hai (login CSRF se bachao)."""
    nonce = new_one_time_code()
    state = create_signed_token({"mode": "login", "nonce_hash": hash_code(nonce)}, STATE_PURPOSE, STATE_TTL, settings)
    return client.authorization_url(LOGIN_SCOPES, state), nonce


def handle_callback(
    db: Database,
    settings: Settings,
    client: GoogleClient,
    *,
    code: str | None,
    state: str | None,
    error: str | None,
    nonce_cookie: str | None,
    on_connected: Callable[[ObjectId], None] | None = None,
) -> str:
    """API-04: Google callback sambhalta hai aur website ka redirect URL deta hai. Har nateeja redirect hai.

    `on_connected(user_id)` courses import hone ke baad chalta hai (route isse initial sync shuru karta hai).
    """
    try:
        claims = decode_signed_token(state or "", STATE_PURPOSE, settings)
    except InvalidTokenError:
        return frontend_redirect(settings, error="invalid_state")
    mode = claims.get("mode")

    if error or not code:  # UC-03 3a: user ne consent cancel kiya, kuch save nahi hota
        return frontend_redirect(settings, error="denied", mode=str(mode))
    try:
        if mode == "login":
            if not nonce_cookie or hash_code(nonce_cookie) != claims.get("nonce_hash"):
                return frontend_redirect(settings, error="invalid_state")
            return _complete_login(db, settings, client, code)
        if mode == "connect":
            return _complete_connect(db, settings, client, str(claims.get("sub", "")), code, on_connected)
    except GoogleError as exc:
        logger.warning("Google OAuth callback failed: %s", exc.kind)
        return frontend_redirect(settings, error="provider_error", mode=str(mode))
    return frontend_redirect(settings, error="invalid_state")


def _complete_connect(
    db: Database,
    settings: Settings,
    client: GoogleClient,
    user_id: str,
    code: str,
    on_connected: Callable[[ObjectId], None] | None = None,
) -> str:
    """UC-03 steps 4-6: tokens lekar encrypt karke save karta hai; Classroom scope na mile to kuch save nahi.

    UC-08 trigger: courses import ho jayein to `on_connected` se initial sync shuru hoti hai (API-04).
    """
    try:
        user = db.users.find_one({"_id": ObjectId(user_id), "status": "active"})
    except InvalidId:
        user = None
    if user is None:
        return frontend_redirect(settings, error="invalid_state")

    tokens = client.exchange_code(code)
    if COURSES_SCOPE not in tokens.scopes:  # user ne Classroom wala checkbox untick kar diya
        return frontend_redirect(settings, error="missing_scopes", mode="connect")
    profile = client.fetch_profile(tokens.access_token)
    save_connection(db, settings, user["_id"], tokens, profile)

    # UC-03 step 5: courses abhi laate hain. Fail ho to bhi connection save rehta hai;
    # website wajah dikhati hai aur dobara koshish ka option deti hai (UC-03 exceptions).
    try:
        count = course_service.import_courses(db, settings, client, user["_id"])
    except AppError as exc:
        logger.warning("Initial course import failed: %s", exc.error)
        return frontend_redirect(settings, status="connected", mode="connect", courses="error")
    if on_connected is not None and count > 0:
        on_connected(user["_id"])
    return frontend_redirect(settings, status="connected", mode="connect", courses=str(count))


def save_connection(
    db: Database, settings: Settings, user_id: ObjectId, tokens: GoogleTokens, profile: GoogleProfile
) -> None:
    """Google connection save karta hai; tokens sirf encrypted form mein (SEC-01, BR-01)."""
    cipher = TokenCipher(settings)
    existing = db.google_connections.find_one({"user_id": user_id}) or {}
    refresh_enc = cipher.encrypt(tokens.refresh_token) if tokens.refresh_token else existing.get("refresh_token_enc")
    now = utcnow()
    db.google_connections.update_one(
        {"user_id": user_id},
        {
            "$set": {
                "google_sub": profile.sub,
                "google_email": profile.email,
                "access_token_enc": cipher.encrypt(tokens.access_token),
                "refresh_token_enc": refresh_enc,
                "expires_at": tokens.expires_at,
                "scopes": tokens.scopes,
                "status": "active",
                "refreshed_at": now,
            },
            "$setOnInsert": {"connected_at": now},
        },
        upsert=True,
    )


def _complete_login(db: Database, settings: Settings, client: GoogleClient, code: str) -> str:
    """UC-01 2a / UC-02: Google profile se account dhoondta ya banata hai, phir ek-baar wala code deta hai.

    Login ke Google tokens save nahi hote aur revoke bhi nahi hote: revoke se Classroom connection bhi toot jata.
    """
    tokens = client.exchange_code(code)
    profile = client.fetch_profile(tokens.access_token)
    if not profile.email_verified or not profile.email:
        return frontend_redirect(settings, error="email_not_verified", mode="login")

    user = _find_or_create_google_user(db, profile)
    if user.get("status") != "active":
        return frontend_redirect(settings, error="account_unavailable", mode="login")

    one_time_code = new_one_time_code()
    db.oauth_login_codes.insert_one(
        {"code_hash": hash_code(one_time_code), "user_id": user["_id"], "created_at": utcnow()}
    )
    return frontend_redirect(settings, code=one_time_code)


def _find_or_create_google_user(db: Database, profile: GoogleProfile) -> dict:
    """Google ID ya verified email se user dhoondta hai; na mile to bina password ka naya account (UC-01 2a)."""
    user = db.users.find_one({"google_sub": profile.sub})
    if user:
        return user
    email = normalize_email(profile.email)
    user = db.users.find_one({"email": email})
    if user:  # Google ne email verify ki hai, is liye isi account se jod dete hain
        db.users.update_one({"_id": user["_id"]}, {"$set": {"google_sub": profile.sub}})
        return user
    new_user = {**new_user_document(profile.name or email, email, "google"), "google_sub": profile.sub}
    try:
        new_user["_id"] = db.users.insert_one(new_user).inserted_id
    except DuplicateKeyError:  # isi waqt doosri request ne bana diya
        return db.users.find_one({"email": email})
    return new_user


def exchange_login_code(db: Database, settings: Settings, code: str) -> AuthResponse:
    """Ek-baar wala code EDNOVA session se badalta hai; code dobara use nahi ho sakta."""
    record = db.oauth_login_codes.find_one_and_delete({"code_hash": hash_code(code)})
    expired_before = utcnow() - timedelta(seconds=OAUTH_LOGIN_CODE_TTL_SECONDS)
    user = None
    if record and as_utc(record["created_at"]) >= expired_before:
        user = db.users.find_one({"_id": record["user_id"], "status": "active"})
    if user is None:
        raise AppError(400, "invalid_code", "This sign-in link has expired. Please sign in again.")
    return issue_session(user, settings)
