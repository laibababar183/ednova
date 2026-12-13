"""Google access-token lifecycle: decrypt, refresh and reauth marking (FR-002, SEC-01).

Kept separate from google_service so course/sync services can use it without import cycles.
"""

from datetime import timedelta

from bson import ObjectId
from pymongo.database import Database

from app.core.config import Settings
from app.core.db import as_utc, utcnow
from app.core.errors import AppError
from app.core.security import TokenCipher
from app.integrations.google_client import GoogleClient, GoogleError

# Access token expire hone se itna pehle refresh kar lete hain
REFRESH_MARGIN = timedelta(seconds=60)


def _reauth_required() -> AppError:
    """Google ki ijazat khatam ho gayi; user ko dobara connect karna hoga."""
    return AppError(409, "google_reauth_required", "Please reconnect your Google account.")


def get_valid_access_token(db: Database, settings: Settings, client: GoogleClient, user_id: ObjectId) -> str:
    """FR-002: valid Google access token deta hai, zaroorat ho to refresh karke.

    Refresh token reject ho jaye to connection 'reauth_required' ho jata hai.
    """
    connection = db.google_connections.find_one({"user_id": user_id})
    if connection is None or connection.get("status") == "disconnected":
        raise AppError(409, "google_not_connected", "Connect your Google account first.")
    if connection.get("status") != "active":
        raise _reauth_required()

    cipher = TokenCipher(settings)
    if as_utc(connection["expires_at"]) - REFRESH_MARGIN > utcnow():
        return cipher.decrypt(connection["access_token_enc"])

    if not connection.get("refresh_token_enc"):
        _mark_reauth_required(db, user_id)
        raise _reauth_required()
    try:
        tokens = client.refresh(cipher.decrypt(connection["refresh_token_enc"]))
    except GoogleError as exc:
        if exc.kind in ("invalid_grant", "unauthorized"):
            _mark_reauth_required(db, user_id)
            raise _reauth_required() from exc
        raise AppError(502, "google_unavailable", "Google is not responding. Please try again.") from exc

    db.google_connections.update_one(
        {"user_id": user_id},
        {
            "$set": {
                "access_token_enc": cipher.encrypt(tokens.access_token),
                "refresh_token_enc": cipher.encrypt(
                    tokens.refresh_token or cipher.decrypt(connection["refresh_token_enc"])
                ),
                "expires_at": tokens.expires_at,
                "refreshed_at": utcnow(),
            }
        },
    )
    return tokens.access_token


def _mark_reauth_required(db: Database, user_id: ObjectId) -> None:
    """Connection ko 'reauth_required' mark karta hai takay UI dobara connect karne ko kahe."""
    db.google_connections.update_one({"user_id": user_id}, {"$set": {"status": "reauth_required"}})
