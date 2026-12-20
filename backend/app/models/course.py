"""Course schemas (API-05, FR-003, FR-005, FR-012, SRS 4.4 Course entity)."""

from datetime import datetime

from pydantic import BaseModel

from app.models.sync import SyncStatus, sync_error_message


class CourseOut(BaseModel):
    """Course ki info jo website/extension ko milti hai, sync halat ke saath (FR-012)."""

    id: str
    gcr_course_id: str
    name: str
    section: str | None = None
    alternate_link: str | None = None
    sync_status: SyncStatus
    last_synced_at: datetime | None = None
    # FR-012: failure ko current status se alag pehchanne ke liye (sirf failed par)
    sync_error: str | None = None
    sync_error_message: str | None = None
    # FR-027 / Figure 4.17: course ke kitne materials index ho chuke hain (chat/quiz inhi se jawab dete hain)
    material_count: int = 0


class CourseListResponse(BaseModel):
    """API-05 ka jawab: user ke courses."""

    courses: list[CourseOut]


def course_out(course: dict, material_count: int = 0) -> CourseOut:
    """MongoDB course document ko CourseOut mein badalta hai (material_count backend ginta hai)."""
    status = course.get("sync_status", "pending")
    error = course.get("last_sync_error") if status == "failed" else None
    return CourseOut(
        id=str(course["_id"]),
        gcr_course_id=course["gcr_course_id"],
        name=course["name"],
        section=course.get("section"),
        alternate_link=course.get("alternate_link"),
        sync_status=status,
        last_synced_at=course.get("last_synced_at"),
        sync_error=error,
        sync_error_message=sync_error_message(error),
        material_count=material_count,
    )
