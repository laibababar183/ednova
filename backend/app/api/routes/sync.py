"""Knowledge-base sync endpoints (API-09, FR-012, decided manual "Sync now", NFR-05)."""

from datetime import timedelta
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends
from fastapi.responses import JSONResponse

from app.core.db import as_utc, utcnow
from app.core.deps import CurrentUser, DbDep, SettingsDep
from app.core.errors import AppError
from app.integrations.google_client import GoogleClient, get_google_client
from app.integrations.vector_store import VectorStore, get_vector_store
from app.models.sync import DocumentCounts, SyncStartResponse, SyncStatusResponse, sync_error_message
from app.services import course_service, sync_service
from app.workers.jobs import sync_user_in_background

router = APIRouter(prefix="/api/courses", tags=["sync"])

GoogleDep = Annotated[GoogleClient, Depends(get_google_client)]
VectorStoreDep = Annotated[VectorStore, Depends(get_vector_store)]


@router.get("/{course_id}/sync-status")
def sync_status(course_id: str, user: CurrentUser, db: DbDep) -> SyncStatusResponse:
    """API-09: course ki sync halat, aakhri kamyab sync aur error category; doosre ka course 403 (NFR-05)."""
    course = course_service.get_owned_course(db, user["_id"], course_id)
    category = course.get("last_sync_error") if course.get("sync_status") == "failed" else None
    return SyncStatusResponse(
        course_id=str(course["_id"]),
        status=course.get("sync_status", "pending"),
        last_successful_sync=course.get("last_synced_at"),
        last_attempt_at=course.get("last_sync_attempt_at"),
        error_category=category,
        error_message=sync_error_message(category),
        documents=DocumentCounts(**sync_service.course_document_counts(db, course["_id"])),
    )


@router.post("/{course_id}/sync", status_code=202, response_model=SyncStartResponse)
def sync_now(
    course_id: str,
    user: CurrentUser,
    db: DbDep,
    settings: SettingsDep,
    google: GoogleDep,
    store: VectorStoreDep,
    background: BackgroundTasks,
) -> JSONResponse:
    """Manual "Sync now" (decided addition): 5 minute cooldown; sync response ke baad background mein chalti hai."""
    course = course_service.get_owned_course(db, user["_id"], course_id)
    if course.get("hidden"):
        # Hide class: hidden course ka sync band hai (Pinecone/Groq kharcha nahi); pehle unhide karna hoga
        raise AppError(409, "course_hidden", "Unhide this class to update it.")
    connection = db.google_connections.find_one({"user_id": user["_id"]}, {"status": 1})
    if connection is None:
        raise AppError(409, "google_not_connected", "Connect your Google account first.")
    if connection.get("status") != "active":
        raise AppError(409, "google_reauth_required", "Please reconnect your Google account.")

    now = utcnow()
    lease = course.get("sync_lease_until")
    if lease is not None and as_utc(lease) > now:
        body = SyncStartResponse(course_id=course_id, status="syncing", message="This course is already updating.")
        return JSONResponse(body.model_dump(), status_code=202)

    last_attempt = course.get("last_sync_attempt_at")
    cooldown = timedelta(minutes=settings.manual_sync_cooldown_minutes)
    if last_attempt is not None and as_utc(last_attempt) + cooldown > now:
        wait = int((as_utc(last_attempt) + cooldown - now).total_seconds()) + 1
        raise AppError(
            429,
            "sync_too_soon",
            "This course was updated a moment ago. Please try again in a few minutes.",
            {"retry_after_seconds": wait},
        )

    background.add_task(sync_user_in_background, db, settings, google, store, user["_id"], [course["_id"]])
    body = SyncStartResponse(course_id=course_id, status="syncing", message="Updating course content.")
    return JSONResponse(body.model_dump(), status_code=202)
