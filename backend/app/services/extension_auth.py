"""Website -> extension sign-in handoff (FR-027, UC-02 1a, CON-03, BR-01, TBD-09).

The extension never shows a password or Google form: the user signs in on the website, the website asks
the backend for a one-time code and passes it to the extension (Chrome `externally_connectable`, only
from the website origin). The extension exchanges the code for its own EDNOVA JWT, stored in
chrome.storage.local. Google tokens never leave the backend.

Codes live in their own collection (not `oauth_login_codes`), so a Google sign-in code cannot be used
by the extension and an extension code cannot sign in the website. Only a hash is stored; a code works
once and expires after EXTENSION_CODE_TTL_SECONDS.
"""

import logging
from datetime import timedelta

from pymongo.database import Database

from app.core.config import Settings
from app.core.db import EXTENSION_CODE_TTL_SECONDS, as_utc, utcnow
from app.core.errors import AppError
from app.core.security import hash_code, new_one_time_code
from app.models.extension import ExtensionCodeOut
from app.models.user import AuthResponse
from app.services.account_deletion import DeletionContext, DeletionStep, register_data_step
from app.services.auth_service import issue_session

logger = logging.getLogger("ednova")

INVALID_CODE_MESSAGE = "This extension sign-in link has expired. Please try connecting the extension again."


def create_extension_code(db: Database, user: dict) -> ExtensionCodeOut:
    """Signed-in user ke liye naya ek-baar wala code; DB mein sirf us ka hash jata hai."""
    code = new_one_time_code()
    db.extension_login_codes.insert_one({"code_hash": hash_code(code), "user_id": user["_id"], "created_at": utcnow()})
    logger.info("extension sign-in code issued user=%s", user["_id"])
    return ExtensionCodeOut(code=code, expires_in=EXTENSION_CODE_TTL_SECONDS)


def exchange_extension_code(db: Database, settings: Settings, code: str) -> AuthResponse:
    """Code ko extension ke EDNOVA session se badalta hai; code pehli koshish mein hi mit jata hai (dobara nahi)."""
    record = db.extension_login_codes.find_one_and_delete({"code_hash": hash_code(code)})
    expired_before = utcnow() - timedelta(seconds=EXTENSION_CODE_TTL_SECONDS)
    user = None
    if record and as_utc(record["created_at"]) >= expired_before:
        user = db.users.find_one({"_id": record["user_id"], "status": "active"})
    if user is None:
        raise AppError(400, "invalid_code", INVALID_CODE_MESSAGE)
    logger.info("extension session issued user=%s", user["_id"])
    return issue_session(user, settings)


def _delete_extension_codes(ctx: DeletionContext) -> None:
    """FR-004: user ke bache hue extension codes bhi mitao."""
    ctx.db.extension_login_codes.delete_many({"user_id": ctx.user_id})


register_data_step(DeletionStep("extension_login_codes", _delete_extension_codes))
