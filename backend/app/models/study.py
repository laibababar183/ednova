"""Study tools schemas: quizzes, quiz attempts, notes and summaries (FR-008, FR-009, UC-05..UC-07, API-08, BR-08).

Every generated output carries `label` (BR-08: AI-generated quizzes, notes and summaries are supplementary aids).
Quiz answer keys stay on the server; clients only get them back after submitting an attempt (UC-06).
"""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

from app.models.chat import SourceRef

AI_LABEL = "AI-generated supplementary study aid. Check it against your course materials."

StudyToolType = Literal["quiz", "notes", "summary"]
QuestionType = Literal["mcq", "short_answer"]
QuizMode = Literal["mcq", "short_answer", "mixed"]
GenerationStatus = Literal["generated", "insufficient_course_content"]

MAX_TOPIC_CHARS = 200
MIN_QUESTIONS = 1
MAX_QUESTIONS = 15


class StudyOptions(BaseModel):
    """API-08 'options': quiz ke sawalon ki qism aur ginti (notes/summary ke liye ignore)."""

    question_type: str = "mcq"  # UC-05: unsupported format MCQ par fallback karta hai (400 nahi)
    num_questions: int = Field(default=5, ge=MIN_QUESTIONS, le=MAX_QUESTIONS)


class StudyToolRequest(BaseModel):
    """API-08 request: type (quiz/notes/summary), aur topic ya ek document (UC-05 2a, UC-07 2a)."""

    type: StudyToolType
    topic: str | None = None
    document_id: str | None = None
    options: StudyOptions = Field(default_factory=StudyOptions)


class QuizQuestionOut(BaseModel):
    """Student ko dikhne wala sawal: jawab/answer key ke baghair."""

    index: int
    type: QuestionType
    question: str
    options: list[str] = Field(default_factory=list)


class QuizOut(BaseModel):
    """Generate/khula hua quiz (answer key nahi)."""

    id: str
    course_id: str
    title: str
    topic: str | None
    document_id: str | None
    question_type: QuizMode
    questions: list[QuizQuestionOut]
    sources: list[SourceRef]
    label: str = AI_LABEL
    created_at: datetime


class StudyNoteOut(BaseModel):
    """Notes ya summary (UC-07)."""

    id: str
    course_id: str
    kind: Literal["notes", "summary"]
    title: str
    topic: str | None
    document_id: str | None
    content: str
    sources: list[SourceRef]
    coverage_note: str | None = None  # FR-009: material ka kuch hissa hi shamil hua ho to bataya jata hai
    label: str = AI_LABEL
    created_at: datetime


class StudyToolResponse(BaseModel):
    """API-08 response: generated content aur status; material na ho to saaf message (FR-008 acceptance)."""

    type: StudyToolType
    status: GenerationStatus
    message: str | None = None
    quiz: QuizOut | None = None
    note: StudyNoteOut | None = None
    label: str = AI_LABEL


class QuizSummary(BaseModel):
    """Course ke quizzes ki list ka ek item."""

    id: str
    title: str
    topic: str | None
    question_type: QuizMode
    question_count: int
    attempt_count: int
    best_score: int | None
    created_at: datetime


class QuizList(BaseModel):
    """Course ke quizzes, naye pehle."""

    quizzes: list[QuizSummary]


class AnswerIn(BaseModel):
    """Ek sawal ka jawab: MCQ ke liye choice_index, short answer ke liye text."""

    index: int = Field(ge=0)
    choice_index: int | None = Field(default=None, ge=0)
    text: str | None = Field(default=None, max_length=2000)


class AttemptRequest(BaseModel):
    """UC-06: quiz submit (jo sawal chhoda wo ghalat ginta hai)."""

    answers: list[AnswerIn] = Field(default_factory=list, max_length=MAX_QUESTIONS)


class SelfCheckRequest(BaseModel):
    """UC-06 assumption: short-answer sawalon ko student model answer se mila kar khud mark karta hai."""

    marks: dict[int, bool]


class QuestionResult(BaseModel):
    """Submit ke baad har sawal ka nateeja, sahi jawab aur explanation (UC-06 step 5)."""

    index: int
    type: QuestionType
    question: str
    options: list[str] = Field(default_factory=list)
    your_choice_index: int | None = None
    your_text: str | None = None
    correct_index: int | None = None
    model_answer: str | None = None
    explanation: str
    is_correct: bool | None  # short answer: self-check se pehle None


class AttemptOut(BaseModel):
    """UC-06 response: score, total aur har sawal ka nateeja."""

    id: str
    quiz_id: str
    course_id: str
    status: Literal["scored", "pending_self_check"]
    score: int
    total: int
    results: list[QuestionResult]
    label: str = AI_LABEL
    attempted_at: datetime


class NoteList(BaseModel):
    """Course ke saved notes/summaries, naye pehle."""

    notes: list[StudyNoteOut]


class DocumentOut(BaseModel):
    """Index hua document jis ka summary/quiz banaya ja sakta hai (UC-05 2a, UC-07 2a)."""

    id: str
    title: str
    source_type: str | None
    mime_type: str | None
    link: str | None
    chunk_count: int


class DocumentList(BaseModel):
    """Course ke indexed documents."""

    documents: list[DocumentOut]
