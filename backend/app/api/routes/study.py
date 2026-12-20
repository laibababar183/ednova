"""Study tool endpoints (API-08, FR-008, FR-009, UC-05..UC-07, BR-08, NFR-05).

API-08 is in the SRS. The quiz/notes/documents read endpoints and the attempt endpoints are additions
needed for UC-05 2a, UC-06 and UC-07 ("saved so it can be attempted", "optionally saved").
Every endpoint checks that the course / quiz / attempt belongs to the signed-in user.
"""

from typing import Annotated

from fastapi import APIRouter, Depends

from app.core.deps import CurrentUser, DbDep, SettingsDep
from app.core.rate_limit import check_rate_limit
from app.integrations.llm import LLMClient, get_optional_llm
from app.integrations.vector_store import VectorStore, get_optional_vector_store
from app.models.study import (
    AttemptOut,
    AttemptRequest,
    DocumentList,
    NoteList,
    QuizList,
    QuizOut,
    SelfCheckRequest,
    StudyToolRequest,
    StudyToolResponse,
)
from app.services import course_service, study_service

router = APIRouter(tags=["study-tools"])

OptionalStoreDep = Annotated[VectorStore | None, Depends(get_optional_vector_store)]
OptionalLLMDep = Annotated[LLMClient | None, Depends(get_optional_llm)]


@router.post("/api/courses/{course_id}/study-tools")
def generate(
    course_id: str,
    body: StudyToolRequest,
    user: CurrentUser,
    db: DbDep,
    settings: SettingsDep,
    store: OptionalStoreDep,
    llm: OptionalLLMDep,
) -> StudyToolResponse:
    """API-08: quiz, notes ya summary (topic ya document se); 403 doosre ka course, 400 ghalat input, 429, 502."""
    course = course_service.get_owned_course(db, user["_id"], course_id)
    study_service.validate_request(body)
    check_rate_limit(db, "study", user["_id"], settings.study_rate_per_minute)
    return study_service.generate(db, settings, store, llm, user, course, body)


@router.get("/api/courses/{course_id}/quizzes")
def quizzes(course_id: str, user: CurrentUser, db: DbDep) -> QuizList:
    """Course ke saved quizzes (UC-06 step 1 ke liye)."""
    course = course_service.get_owned_course(db, user["_id"], course_id)
    return QuizList(quizzes=study_service.list_quizzes(db, user, course))


@router.get("/api/courses/{course_id}/notes")
def notes(course_id: str, user: CurrentUser, db: DbDep) -> NoteList:
    """UC-07: course ke saved notes aur summaries."""
    course = course_service.get_owned_course(db, user["_id"], course_id)
    return NoteList(notes=study_service.list_notes(db, user, course))


@router.get("/api/courses/{course_id}/documents")
def documents(course_id: str, user: CurrentUser, db: DbDep) -> DocumentList:
    """UC-05 2a / UC-07 2a: indexed documents jinhein quiz/summary ke liye chuna ja sakta hai."""
    course = course_service.get_owned_course(db, user["_id"], course_id)
    return DocumentList(documents=study_service.list_documents(db, course))


@router.get("/api/quizzes/{quiz_id}")
def quiz(quiz_id: str, user: CurrentUser, db: DbDep) -> QuizOut:
    """UC-06: saved quiz kholna (answer key ke baghair)."""
    return study_service.get_quiz(db, user, quiz_id)


@router.post("/api/quizzes/{quiz_id}/attempts", status_code=201)
def attempt(quiz_id: str, body: AttemptRequest, user: CurrentUser, db: DbDep) -> AttemptOut:
    """UC-06: quiz submit; score, sahi jawab aur explanations; attempt save hota hai."""
    return study_service.submit_attempt(db, user, quiz_id, body.answers)


@router.post("/api/quiz-attempts/{attempt_id}/self-check")
def self_check(attempt_id: str, body: SelfCheckRequest, user: CurrentUser, db: DbDep) -> AttemptOut:
    """UC-06 assumption: short answers ka self-check; score mukammal hota hai."""
    return study_service.self_check(db, user, attempt_id, body.marks)
