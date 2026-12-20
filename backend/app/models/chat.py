"""Course chat schemas (FR-006, FR-007, API-06, API-07, SRS 4.4 ChatSession / ChatMessage)."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

from app.models.sync import SyncStatus

# Algorithm 1 output "status": a grounded answer, or the BR-04 limitation response
ChatStatus = Literal["answered", "insufficient_course_content"]
ANSWERED: ChatStatus = "answered"
INSUFFICIENT: ChatStatus = "insufficient_course_content"

MAX_QUESTION_CHARS = 2000


class ChatRequest(BaseModel):
    """API-06 request: sawal aur (follow-up ke liye) purana session_id."""

    question: str
    session_id: str | None = None


class SourceRef(BaseModel):
    """Jawab ka ek source (UC-04 postcondition: answer with source references)."""

    index: int  # jawab mein [index] isi source ki taraf ishara hai
    title: str
    source_type: str | None = None
    source_id: str | None = None
    link: str | None = None
    snippet: str
    score: float
    cited: bool  # jawab ne [index] likh kar isay use kiya ya nahi


class ChatResponse(BaseModel):
    """API-06 response: jawab, sources, status aur message IDs (Fig 4.3 step 21)."""

    session_id: str
    status: ChatStatus
    answer: str
    sources: list[SourceRef]
    question_message_id: str
    answer_message_id: str
    sync_status: SyncStatus
    last_synced_at: datetime | None  # UC-04 assumption: knowledge base sync ho rahi ho to last-sync dikhta hai


class ChatMessageOut(BaseModel):
    """History ka ek message (FR-007)."""

    id: str
    session_id: str
    role: Literal["user", "assistant"]
    content: str
    status: ChatStatus | None = None
    sources: list[SourceRef] = Field(default_factory=list)
    created_at: datetime


class ChatHistoryResponse(BaseModel):
    """API-07 response: messages (purane se naye) aur pagination metadata."""

    messages: list[ChatMessageOut]
    page: int
    limit: int
    total: int
    has_more: bool


class ChatSessionOut(BaseModel):
    """Ek conversation thread (FR-007: past conversation threads)."""

    id: str
    title: str
    message_count: int
    created_at: datetime
    updated_at: datetime


class ChatSessionList(BaseModel):
    """Course ke threads, naye pehle."""

    sessions: list[ChatSessionOut]
