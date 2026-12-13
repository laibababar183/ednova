"""Account registration, sign-in and session issuing (FR-001, UC-01, UC-02, BR-01)."""

from pymongo.database import Database
from pymongo.errors import DuplicateKeyError

from app.core.config import Settings
from app.core.db import utcnow
from app.core.errors import AppError
from app.core.security import create_access_token, hash_password, verify_password
from app.models.user import (
    DEFAULT_PREFERENCES,
    AuthResponse,
    LoginRequest,
    RegisterRequest,
    normalize_email,
    user_out,
)
from app.services import login_rate_limit

# Account na mile tab bhi bcrypt chalta hai, takay response time se
# pata na chale ke email registered hai ya nahi
_DUMMY_HASH = hash_password("dummy-password-for-timing")


def _email_taken() -> AppError:
    """Email pehle se registered hone ka 409 error; user ko sign in ka mashwara (UC-01 exceptions)."""
    return AppError(409, "email_taken", "An account with this email already exists. Please sign in instead.")


def _invalid_credentials() -> AppError:
    """Generic 401: ye nahi batata ke email ghalat hai ya password (UC-02 exceptions)."""
    return AppError(401, "invalid_credentials", "Incorrect email or password.")


def new_user_document(name: str, email: str, auth_provider: str, password_hash: str | None = None) -> dict:
    """Naye user ka MongoDB document banata hai (SRS 4.4 User entity)."""
    return {
        "name": name,
        "email": email,
        "password_hash": password_hash,
        "auth_provider": auth_provider,
        "status": "active",
        "preferences": dict(DEFAULT_PREFERENCES),
        "created_at": utcnow(),
    }


def register_user(db: Database, data: RegisterRequest) -> dict:
    """Email/password se account banata hai; email pehle se ho to 409 (FR-001, UC-01)."""
    email = normalize_email(data.email)
    if db.users.find_one({"email": email}, {"_id": 1}):
        raise _email_taken()
    user = new_user_document(data.name, email, "password", hash_password(data.password))
    try:
        user["_id"] = db.users.insert_one(user).inserted_id
    except DuplicateKeyError as exc:  # do requests ek saath aayein to bhi duplicate na bane
        raise _email_taken() from exc
    return user


def authenticate(db: Database, data: LoginRequest) -> dict:
    """Email/password check karta hai; ghalat ho to generic 401, baar baar ghalat ho to 429 (UC-02)."""
    email = normalize_email(data.email)
    login_rate_limit.ensure_not_locked(db, email)
    user = db.users.find_one({"email": email, "status": "active"})
    password_ok = verify_password(data.password, user.get("password_hash") if user else _DUMMY_HASH)
    if user is None or not password_ok:
        login_rate_limit.record_failure(db, email)
        raise _invalid_credentials()
    login_rate_limit.clear_failures(db, email)
    return user


def issue_session(user: dict, settings: Settings) -> AuthResponse:
    """User ke liye EDNOVA access token aur summary banata hai; Google token kabhi nahi (BR-01)."""
    return AuthResponse(
        access_token=create_access_token(str(user["_id"]), settings),
        expires_in=settings.jwt_expires_minutes * 60,
        user=user_out(user),
    )
