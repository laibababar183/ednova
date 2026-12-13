"""Password hashing, JWTs, signed one-off tokens and token encryption (FR-001, FR-002, SEC-01, NFR-04)."""

import hashlib
import secrets
from datetime import timedelta

import bcrypt
import jwt
from cryptography.fernet import Fernet, InvalidToken

from app.core.config import Settings
from app.core.db import utcnow
from app.core.errors import ServiceNotConfigured

JWT_ALGORITHM = "HS256"
ACCESS_TOKEN_TYPE = "access"


class InvalidTokenError(Exception):
    """Token ghalat, expired ya kisi aur purpose ka ho to ye uthta hai."""


def hash_password(password: str) -> str:
    """Password ka bcrypt hash banata hai; asli password kabhi save nahi hota (FR-001)."""
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


def verify_password(password: str, password_hash: str | None) -> bool:
    """Password ko hash se milata hai. Google-only account (hash nahi) ya kharab hash par False."""
    if not password_hash:
        return False
    try:
        return bcrypt.checkpw(password.encode("utf-8"), password_hash.encode("utf-8"))
    except ValueError:
        return False


def _jwt_secret(settings: Settings) -> str:
    """JWT secret deta hai; set na ho to 503 (auth service not configured)."""
    if not settings.jwt_secret:
        raise ServiceNotConfigured("auth")
    return settings.jwt_secret


def create_signed_token(payload: dict, purpose: str, ttl: timedelta, settings: Settings) -> str:
    """Kisi khaas kaam (purpose) ke liye expiry wala signed JWT banata hai."""
    now = utcnow()
    claims = {**payload, "purpose": purpose, "iat": now, "exp": now + ttl}
    return jwt.encode(claims, _jwt_secret(settings), algorithm=JWT_ALGORITHM)


def decode_signed_token(token: str, purpose: str, settings: Settings) -> dict:
    """Signed JWT verify karta hai: signature, expiry aur purpose teeno match hone chahiye."""
    try:
        claims = jwt.decode(token, _jwt_secret(settings), algorithms=[JWT_ALGORITHM])
    except jwt.PyJWTError as exc:
        raise InvalidTokenError("invalid token") from exc
    if claims.get("purpose") != purpose:
        raise InvalidTokenError("wrong token purpose")
    return claims


def create_access_token(user_id: str, settings: Settings) -> str:
    """Login session ka access token banata hai; website aur extension dono yahi use karte hain (UC-02, BR-01)."""
    ttl = timedelta(minutes=settings.jwt_expires_minutes)
    return create_signed_token({"sub": user_id}, ACCESS_TOKEN_TYPE, ttl, settings)


def decode_access_token(token: str, settings: Settings) -> str:
    """Access token se user ID nikalta hai, ghalat ya expired ho to InvalidTokenError."""
    claims = decode_signed_token(token, ACCESS_TOKEN_TYPE, settings)
    subject = claims.get("sub")
    if not isinstance(subject, str) or not subject:
        raise InvalidTokenError("missing subject")
    return subject


def new_one_time_code() -> str:
    """URL-safe random code banata hai (jaise Google login ke baad ka ek-baar wala code)."""
    return secrets.token_urlsafe(32)


def hash_code(code: str) -> str:
    """One-time code ka SHA-256 hash; DB mein sirf hash rehta hai, asli code nahi."""
    return hashlib.sha256(code.encode("utf-8")).hexdigest()


class TokenCipher:
    """Google OAuth tokens ko DB mein save karne se pehle encrypt karta hai (SEC-01, BR-01)."""

    def __init__(self, settings: Settings) -> None:
        """TOKEN_ENCRYPTION_KEY se Fernet banata hai; key na ho ya ghalat ho to 503."""
        if not settings.token_encryption_key:
            raise ServiceNotConfigured("token encryption")
        try:
            self._fernet = Fernet(settings.token_encryption_key.encode("utf-8"))
        except ValueError as exc:
            raise ServiceNotConfigured("token encryption") from exc

    def encrypt(self, plaintext: str) -> str:
        """Plain token ko encrypted string mein badalta hai."""
        return self._fernet.encrypt(plaintext.encode("utf-8")).decode("utf-8")

    def decrypt(self, ciphertext: str) -> str:
        """Encrypted token wapas plain banata hai; data kharab ho to InvalidTokenError."""
        try:
            return self._fernet.decrypt(ciphertext.encode("utf-8")).decode("utf-8")
        except InvalidToken as exc:
            raise InvalidTokenError("cannot decrypt token") from exc
