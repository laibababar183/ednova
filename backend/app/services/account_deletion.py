"""Disconnect Google, delete account data, delete account (FR-004, UC-14, UC-15, BR-03, SEC-09).

Later modules register their own cleanup with `register_data_step` (chats, quiz attempts, notes,
course vectors, analytics), so "delete data" always covers everything linked to the account.
"""

import logging
from collections.abc import Callable
from dataclasses import dataclass

from bson import ObjectId
from pymongo.database import Database

from app.core.config import Settings
from app.core.db import utcnow
from app.core.errors import AppError, ServiceNotConfigured
from app.core.security import InvalidTokenError, TokenCipher
from app.integrations.google_client import GoogleClient, GoogleError
from app.integrations.vector_store import VectorStore
from app.models.account import AccountDataRequest, AccountDataResult

logger = logging.getLogger("ednova")

GOOGLE_PERMISSIONS_URL = "https://myaccount.google.com/permissions"
# Retry worker itni baar koshish karta hai; phir job 'needs_attention' ho kar error log hota hai
MAX_DELETION_ATTEMPTS = 10


@dataclass(frozen=True)
class DeletionContext:
    """Deletion step ko jo chahiye: database, user aur (Pinecone configured ho to) vector store."""

    db: Database
    user_id: ObjectId
    vector_store: VectorStore | None = None


@dataclass(frozen=True)
class DeletionStep:
    """Account se jura data mitane ka ek kadam; `name` result aur retry queue mein dikhta hai."""

    name: str
    run: Callable[[DeletionContext], None]


def _delete_courses(ctx: DeletionContext) -> None:
    """User ke saare course records mitata hai."""
    ctx.db.courses.delete_many({"user_id": ctx.user_id})


def _delete_sign_in_records(ctx: DeletionContext) -> None:
    """Login ki ghalat koshishon aur ek-baar wale Google login codes ke records mitata hai."""
    user = ctx.db.users.find_one({"_id": ctx.user_id}, {"email": 1})
    if user:
        ctx.db.login_attempts.delete_many({"key": user["email"]})
    ctx.db.oauth_login_codes.delete_many({"user_id": ctx.user_id})


DATA_STEPS: list[DeletionStep] = [
    DeletionStep("courses", _delete_courses),
    DeletionStep("sign_in_records", _delete_sign_in_records),
]


def register_data_step(step: DeletionStep) -> None:
    """Baad ke modules apna deletion step yahan jodte hain (jaise chat history, Pinecone vectors).

    Same naam dobara register ho (module dobara import) to duplicate nahi banta.
    """
    if all(existing.name != step.name for existing in DATA_STEPS):
        DATA_STEPS.append(step)


def run_data_steps(ctx: DeletionContext, names: list[str] | None = None) -> tuple[list[str], list[str]]:
    """Deletion steps chalata hai (names diye hon to sirf wo); har step alag try mein (UC-15). (deleted, failed)."""
    deleted: list[str] = []
    failed: list[str] = []
    for step in DATA_STEPS:
        if names is not None and step.name not in names:
            continue
        try:
            step.run(ctx)
            deleted.append(step.name)
        except Exception:  # noqa: BLE001 - one failing store must not stop the rest (UC-15)
            logger.exception("Account data deletion step failed: %s", step.name)
            failed.append(step.name)
    return deleted, failed


def disconnect_google(db: Database, settings: Settings, client: GoogleClient | None, user_id: ObjectId) -> bool | None:
    """UC-14: Google par token revoke karta hai aur stored tokens hamesha mita deta hai.

    Returns: True agar Google ne revoke maan liya, False agar revoke na ho saka, None agar connection tha hi nahi.
    """
    connection = db.google_connections.find_one({"user_id": user_id})
    if connection is None:
        return None
    revoked = _revoke(settings, client, connection)
    db.google_connections.delete_one({"user_id": user_id})  # revoke fail ho tab bhi tokens mitte hain
    if not revoked:
        logger.warning("Google token revocation failed during disconnect")
    return revoked


def _revoke(settings: Settings, client: GoogleClient | None, connection: dict) -> bool:
    """Refresh token (warna access token) Google par revoke karta hai; koi bhi masla ho to False."""
    encrypted = connection.get("refresh_token_enc") or connection.get("access_token_enc")
    if client is None or not encrypted:
        return False
    try:
        client.revoke(TokenCipher(settings).decrypt(encrypted))
    except (GoogleError, InvalidTokenError, ServiceNotConfigured):
        return False
    return True


def perform_account_action(
    db: Database,
    settings: Settings,
    client: GoogleClient | None,
    user: dict,
    request: AccountDataRequest,
    vector_store: VectorStore | None = None,
) -> AccountDataResult:
    """API-16: confirmation check karke disconnect/delete chalata hai (BR-03: bina confirm kuch nahi mitta)."""
    if request.confirm != request.action:
        raise AppError(400, "confirmation_required", "Please confirm this action to continue.")

    user_id = user["_id"]
    had_connection = db.google_connections.count_documents({"user_id": user_id}) > 0
    google_revoked = disconnect_google(db, settings, client, user_id)
    deleted = ["google_connection"] if had_connection else []
    failed: list[str] = []

    if request.action != "disconnect_google":
        step_deleted, failed = run_data_steps(DeletionContext(db, user_id, vector_store))
        deleted.extend(step_deleted)

    if request.action == "delete_account":
        if failed:  # account foran band, lekin record retry ke liye rehta hai
            db.users.update_one({"_id": user_id}, {"$set": {"status": "deletion_pending"}})
        else:
            db.users.delete_one({"_id": user_id})
            deleted.append("account")

    if failed:
        db.deletion_jobs.insert_one(
            {
                "user_id": user_id,
                "action": request.action,
                "failed_steps": failed,
                "status": "pending_retry",
                "attempts": 0,
                "created_at": utcnow(),
            }
        )

    return AccountDataResult(
        action=request.action,
        status="partial" if failed else "completed",
        deleted=deleted,
        failed=failed,
        google_revoked=google_revoked,
        message=_result_message(request.action, failed, google_revoked),
    )


def _result_message(action: str, failed: list[str], google_revoked: bool | None) -> str:
    """User ke liye saaf nateeja message banata hai."""
    if failed:
        message = "Some data could not be deleted yet. We have logged it and will retry automatically."
    elif action == "disconnect_google":
        message = "Google account disconnected."
    elif action == "delete_data":
        message = "Your EDNOVA data has been deleted."
    else:
        message = "Your EDNOVA account has been deleted."
    if google_revoked is False:
        message += f" We could not confirm removal with Google; you can also remove EDNOVA at {GOOGLE_PERMISSIONS_URL}."
    return message


def retry_deletion_jobs(db: Database, vector_store: VectorStore | None) -> int:
    """FR-004/SEC-09: pending deletion jobs ke fail hue steps dobara chalata hai; kitne jobs mukammal hue wo deta hai.

    Sab steps kamyab hon to job 'completed' aur delete_account ho to user record bhi mit jata hai.
    MAX_DELETION_ATTEMPTS ke baad job 'needs_attention' ho jata hai aur error log hota hai.
    """
    completed = 0
    for job in list(db.deletion_jobs.find({"status": "pending_retry"})):
        user_id = job["user_id"]
        known = {step.name for step in DATA_STEPS}
        pending = [name for name in job.get("failed_steps", []) if name in known]
        _, failed = run_data_steps(DeletionContext(db, user_id, vector_store), names=pending)
        attempts = int(job.get("attempts", 0)) + 1
        now = utcnow()
        if not failed:
            if job.get("action") == "delete_account":
                db.users.delete_one({"_id": user_id, "status": "deletion_pending"})
            db.deletion_jobs.update_one(
                {"_id": job["_id"]},
                {"$set": {"status": "completed", "failed_steps": [], "attempts": attempts, "completed_at": now}},
            )
            completed += 1
            continue
        status = "needs_attention" if attempts >= MAX_DELETION_ATTEMPTS else "pending_retry"
        if status == "needs_attention":
            logger.error("Deletion job %s still failing after %d attempts: %s", job["_id"], attempts, failed)
        db.deletion_jobs.update_one(
            {"_id": job["_id"]},
            {"$set": {"status": status, "failed_steps": failed, "attempts": attempts, "last_attempt_at": now}},
        )
    return completed
