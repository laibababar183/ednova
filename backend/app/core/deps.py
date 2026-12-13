"""FastAPI dependencies: settings, database and the signed-in user (NFR-05, SEC-02)."""

from typing import Annotated

from bson import ObjectId
from bson.errors import InvalidId
from fastapi import Depends, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pymongo.database import Database

from app.core.config import Settings
from app.core.errors import AppError
from app.core.security import InvalidTokenError, decode_access_token

_bearer = HTTPBearer(auto_error=False)


def get_app_settings(request: Request) -> Settings:
    """App banate waqt di gayi settings deta hai (tests apni settings de sakte hain)."""
    return request.app.state.settings


def get_db(request: Request) -> Database:
    """App ka MongoDB handle deta hai (tests mein mongomock)."""
    return request.app.state.db


def unauthorized() -> AppError:
    """Session na hone ya expire hone par ek jaisa 401 error."""
    return AppError(401, "unauthorized", "Please sign in again.")


SettingsDep = Annotated[Settings, Depends(get_app_settings)]
DbDep = Annotated[Database, Depends(get_db)]


def get_current_user(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)],
    settings: SettingsDep,
    db: DbDep,
) -> dict:
    """Bearer token se signed-in user nikalta hai; token ghalat ho ya user na mile to 401 (UC-02, NFR-05)."""
    if credentials is None:
        raise unauthorized()
    try:
        user_id = decode_access_token(credentials.credentials, settings)
        user = db.users.find_one({"_id": ObjectId(user_id)})
    except (InvalidTokenError, InvalidId) as exc:
        raise unauthorized() from exc
    if user is None or user.get("status") != "active":
        raise unauthorized()
    return user


# Routes mein: `def handler(user: CurrentUser)` likhne se login zaroori ho jata hai
CurrentUser = Annotated[dict, Depends(get_current_user)]
