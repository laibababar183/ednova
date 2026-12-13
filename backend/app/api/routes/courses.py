"""Course endpoints (API-05, FR-003, FR-005, BR-02)."""

from typing import Literal

from fastapi import APIRouter

from app.core.deps import CurrentUser, DbDep
from app.models.course import CourseListResponse, CourseOut, course_out
from app.services import course_service

router = APIRouter(prefix="/api/courses", tags=["courses"])

SyncStatus = Literal["pending", "syncing", "success", "failed"]


@router.get("")
def list_courses(user: CurrentUser, db: DbDep, status: SyncStatus | None = None) -> CourseListResponse:
    """API-05: signed-in user ke enrolled courses aur unka sync status (website aur extension dono)."""
    courses = course_service.list_user_courses(db, user["_id"], status)
    return CourseListResponse(courses=[course_out(c) for c in courses])


@router.get("/{course_id}")
def get_course(course_id: str, user: CurrentUser, db: DbDep) -> CourseOut:
    """Ek course ki detail; sirf course ka maalik dekh sakta hai (BR-02, NFR-05)."""
    return course_out(course_service.get_owned_course(db, user["_id"], course_id))
