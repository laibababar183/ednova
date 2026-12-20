"""Course chat endpoints (API-06, API-07, FR-006, FR-007, UC-04, NFR-05).

Order follows SRS Figure 4.3: session + course ownership first (401/403), then empty question (400),
then the per-user rate limit (429), then retrieval/LLM (502 on provider failure).
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Query

from app.core.deps import CurrentUser, DbDep, SettingsDep
from app.core.rate_limit import check_rate_limit
from app.integrations.llm import LLMClient, get_optional_llm
from app.integrations.vector_store import VectorStore, get_optional_vector_store
from app.models.chat import ChatHistoryResponse, ChatRequest, ChatResponse, ChatSessionList
from app.services import chat_service, course_service

router = APIRouter(prefix="/api/courses", tags=["chat"])

OptionalStoreDep = Annotated[VectorStore | None, Depends(get_optional_vector_store)]
OptionalLLMDep = Annotated[LLMClient | None, Depends(get_optional_llm)]


@router.post("/{course_id}/chat")
def ask(
    course_id: str,
    body: ChatRequest,
    user: CurrentUser,
    db: DbDep,
    settings: SettingsDep,
    store: OptionalStoreDep,
    llm: OptionalLLMDep,
) -> ChatResponse:
    """API-06: course ke material se jawab (sources ke saath) ya insufficient-course-content status."""
    course = course_service.get_owned_course(db, user["_id"], course_id)
    chat_service.validate_question(body.question)
    check_rate_limit(db, "chat", user["_id"], settings.chat_rate_per_minute)
    return chat_service.ask_question(db, settings, store, llm, user, course, body.question, body.session_id)


@router.get("/{course_id}/chat-history")
def history(
    course_id: str,
    user: CurrentUser,
    db: DbDep,
    session_id: str | None = None,
    page: Annotated[int, Query(ge=1, le=10_000)] = 1,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    search: str | None = None,
) -> ChatHistoryResponse:
    """API-07: is course ki chat history (page, limit, search, aur chahein to ek session)."""
    course = course_service.get_owned_course(db, user["_id"], course_id)
    return chat_service.chat_history(db, user, course, session_id, page, limit, search)


@router.get("/{course_id}/chat-sessions")
def sessions(course_id: str, user: CurrentUser, db: DbDep) -> ChatSessionList:
    """FR-007: course ke conversation threads (naye pehle), takay purani baat cheet dobara khuli ja sake."""
    course = course_service.get_owned_course(db, user["_id"], course_id)
    return ChatSessionList(sessions=chat_service.list_sessions(db, user, course))
