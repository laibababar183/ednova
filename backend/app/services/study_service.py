"""Study tools: quiz, notes and summaries from the selected course's indexed content (FR-008, FR-009, UC-05..UC-07).

- Retrieval is limited to the course namespace (BR-04). No relevant content -> a clear
  "insufficient course content" status without calling the LLM (FR-008 / FR-009 acceptance).
- A single document (UC-05 2a, UC-07 2a) is read through its stored vector IDs; long documents are
  summarised in parts and then combined (map-reduce), and partial coverage is disclosed (FR-009).
- Quiz answer keys stay server-side until an attempt is submitted; attempts are scored and stored for
  performance insights (UC-06, QuizAttempt in SRS 4.4). Short answers are self-checked (UC-06 assumption).
- Every output is labelled as an AI-generated supplementary aid (BR-08).
"""

import logging

from bson import ObjectId
from bson.errors import InvalidId
from pymongo.database import Database

from app.ai import rag, study
from app.core.config import Settings
from app.core.db import utcnow
from app.core.errors import AppError, ServiceNotConfigured
from app.integrations.llm import LLMClient, LLMError
from app.integrations.vector_store import VectorMatch, VectorStore, VectorStoreError, course_namespace
from app.models.chat import SourceRef
from app.models.study import (
    MAX_TOPIC_CHARS,
    AnswerIn,
    AttemptOut,
    DocumentOut,
    QuestionResult,
    QuizOut,
    QuizQuestionOut,
    QuizSummary,
    StudyNoteOut,
    StudyToolRequest,
    StudyToolResponse,
)
from app.services.account_deletion import DeletionContext, DeletionStep, register_data_step

logger = logging.getLogger("ednova")

NO_CONTENT_MESSAGE = (
    "There isn't enough indexed material in this course for that topic yet. Try the course's English "
    "keywords, pick a specific document, or check that the material has been posted and synced."
)
UNINDEXED_DOCUMENT_MESSAGE = (
    "This document has no readable text in EDNOVA (its file type is not supported, it has no text, "
    "or it is still being synced), so it cannot be used for study tools."
)
MAX_LISTED = 50


def _oid(value: str, error: AppError) -> ObjectId:
    """String ko ObjectId; ghalat ho to diya hua error."""
    try:
        return ObjectId(value)
    except (InvalidId, TypeError) as exc:
        raise error from exc


def _ai_error() -> AppError:
    """API-08: AI service failure 502 (provider details nahi)."""
    return AppError(502, "ai_unavailable", "The AI assistant is not responding. Please try again.")


def _retrieval_error() -> AppError:
    """Pinecone band ho to 502."""
    return AppError(502, "retrieval_unavailable", "Course search is not available right now. Please try again.")


def validate_request(request: StudyToolRequest) -> tuple[str | None, str | None]:
    """API-08 400: topic ya document mein se bilkul ek zaroori; topic ki lambai had mein."""
    topic = (request.topic or "").strip() or None
    document_id = (request.document_id or "").strip() or None
    if bool(topic) == bool(document_id):
        raise AppError(400, "topic_or_document_required", "Choose either a topic or a document.")
    if topic and len(topic) > MAX_TOPIC_CHARS:
        raise AppError(400, "topic_too_long", f"Please keep the topic under {MAX_TOPIC_CHARS} characters.")
    return topic, document_id


# ---------------------------------------------------------------- retrieval (BR-04)


def _topic_groups(settings: Settings, store: VectorStore, course: dict, topic: str) -> list[rag.SourceGroup]:
    """Topic ke liye sirf is course ke namespace se threshold paar karne wale chunks."""
    try:
        vector = store.embed_query(topic)
        matches = store.query(course_namespace(str(course["_id"])), vector, settings.study_top_k)
    except VectorStoreError as exc:
        raise _retrieval_error() from exc
    relevant = rag.relevant_matches(matches, settings.rag_min_score)
    logger.info("study retrieval course=%s relevant=%d ids=%s", course["_id"], len(relevant), [m.id for m in relevant])
    return rag.group_sources(relevant)


def _document(db: Database, course: dict, document_id: str) -> dict:
    """Document sirf isi course ka (NFR-05); warna 404."""
    not_found = AppError(404, "document_not_found", "This document was not found in the course.")
    doc = db.documents.find_one({"_id": _oid(document_id, not_found), "course_id": course["_id"]})
    if doc is None:
        raise not_found
    return doc


def _document_chunks(
    settings: Settings, store: VectorStore, course: dict, doc: dict
) -> tuple[list[VectorMatch], str | None]:
    """Document ke chunks (zyada se zyada SUMMARY_MAX_CHUNKS) aur agar kuch hissa reh gaya to us ka note."""
    ids = list(doc.get("vector_ids") or [])
    limit = settings.summary_max_chunks
    try:
        chunks = store.fetch(course_namespace(str(course["_id"])), ids[:limit])
    except VectorStoreError as exc:
        raise _retrieval_error() from exc
    chunks.sort(key=lambda m: int(m.metadata.get("chunk_index", 0)))
    note = None
    if len(ids) > limit:
        note = f"This covers the first {limit} of {len(ids)} sections of the document."
    return [c for c in chunks if str(c.metadata.get("text", "")).strip()], note


def _document_group(doc: dict, chunks: list[VectorMatch]) -> rag.SourceGroup:
    """Poora document ek source [1] ke taur par."""
    return rag.SourceGroup(
        index=1,
        title=str(doc.get("title") or "Document"),
        source_type=doc.get("source_type"),
        source_id=doc.get("source_id"),
        link=doc.get("link"),
        score=1.0,
        chunks=[str(c.metadata["text"]).strip() for c in chunks],
    )


def _sample_for_quiz(group: rag.SourceGroup, max_chars: int) -> rag.SourceGroup:
    """Lamba document ho to poore document mein se barabar faasle par chunks (quiz sirf shuru se na bane)."""
    total = sum(len(c) for c in group.chunks)
    if total <= max_chars:
        return group
    keep = max(1, int(len(group.chunks) * max_chars / total))
    step = len(group.chunks) / keep
    picked = [group.chunks[int(i * step)] for i in range(keep)]
    return rag.SourceGroup(group.index, group.title, group.source_type, group.source_id, group.link, 1.0, picked)


# ---------------------------------------------------------------- generation


def _sources(groups: list[rag.SourceGroup], cited: set[int]) -> list[SourceRef]:
    """Groups ko SourceRef (cited = output ne us source ko use kiya)."""
    return [
        SourceRef(
            index=g.index,
            title=g.title,
            source_type=g.source_type,
            source_id=g.source_id,
            link=g.link,
            snippet=rag.snippet(g.chunks[0] if g.chunks else ""),
            score=round(g.score, 4),
            cited=g.index in cited,
        )
        for g in groups
    ]


def _generate_quiz(
    db: Database,
    settings: Settings,
    llm: LLMClient,
    user: dict,
    course: dict,
    request: StudyToolRequest,
    topic: str | None,
    doc: dict | None,
    groups: list[rag.SourceGroup],
) -> QuizOut:
    """UC-05: JSON quiz banwa kar validate aur save karta hai (answer key response mein nahi)."""
    mode = study.normalize_mode(request.options.question_type)
    count = request.options.num_questions
    if doc is not None:
        groups = [_sample_for_quiz(groups[0], study.QUIZ_CONTEXT_CHARS)]
    focus = study.focus_text(topic, doc.get("title") if doc else None)
    system, turns = study.quiz_prompt(course.get("name", "this course"), focus, mode, count, groups)
    try:
        raw = llm.complete_json(system, turns, max_tokens=min(4000, 350 * count + 300))
    except LLMError as exc:
        raise _ai_error() from exc
    questions = study.validate_questions(raw, mode, count, len(groups))
    if not questions:
        raise AppError(502, "ai_invalid_output", "The AI could not create a usable quiz. Please try again.")
    title = str(raw.get("title") or "").strip()[:120] or f"Quiz: {topic or (doc or {}).get('title', 'document')}"
    sources = _sources(groups, {q["source"] for q in questions if q["source"]})
    now = utcnow()
    quiz_id = db.quizzes.insert_one(
        {
            "user_id": user["_id"],
            "course_id": course["_id"],
            "topic": topic,
            "document_id": doc["_id"] if doc else None,
            "title": title,
            "question_type": mode,
            "questions": questions,
            "sources": [s.model_dump() for s in sources],
            "created_at": now,
        }
    ).inserted_id
    return _quiz_out(db.quizzes.find_one({"_id": quiz_id}))


def _complete(llm: LLMClient, system: str, turns: list) -> str:
    """LLM text call; error 502 ban jata hai."""
    try:
        return llm.complete(system, turns)
    except LLMError as exc:
        raise _ai_error() from exc


def _generate_note(
    db: Database,
    llm: LLMClient,
    user: dict,
    course: dict,
    kind: str,
    topic: str | None,
    doc: dict | None,
    groups: list[rag.SourceGroup],
    coverage_note: str | None,
) -> StudyNoteOut:
    """UC-07: notes ya summary; lamba document pehle hisson mein mukhtasar, phir ek output (map-reduce)."""
    course_name = course.get("name", "this course")
    focus = study.focus_text(topic, doc.get("title") if doc else None)
    if doc is not None:
        parts = study.split_parts(groups[0].chunks)
        if len(parts) > 1:
            condensed = [
                _complete(llm, *study.part_prompt(i, len(parts), "\n\n".join(part))) for i, part in enumerate(parts, 1)
            ]
            groups = [
                rag.SourceGroup(
                    1, groups[0].title, groups[0].source_type, groups[0].source_id, groups[0].link, 1.0, condensed
                )
            ]
    content = _complete(llm, *study.notes_prompt(kind, course_name, focus, groups))
    sources = _sources(groups, rag.cited_indexes(content, len(groups)))
    title_target = topic or (doc or {}).get("title", "document")
    now = utcnow()
    note_id = db.study_notes.insert_one(
        {
            "user_id": user["_id"],
            "course_id": course["_id"],
            "kind": kind,
            "title": f"{'Notes' if kind == 'notes' else 'Summary'}: {title_target}"[:150],
            "topic": topic,
            "document_id": doc["_id"] if doc else None,
            "content": content,
            "sources": [s.model_dump() for s in sources],
            "coverage_note": coverage_note,
            "created_at": now,
        }
    ).inserted_id
    return _note_out(db.study_notes.find_one({"_id": note_id}))


def generate(
    db: Database,
    settings: Settings,
    store: VectorStore | None,
    llm: LLMClient | None,
    user: dict,
    course: dict,
    request: StudyToolRequest,
) -> StudyToolResponse:
    """API-08: quiz / notes / summary banata hai, ya material na ho to insufficient status (LLM ke baghair)."""
    topic, document_id = validate_request(request)
    doc = _document(db, course, document_id) if document_id else None
    if store is None:
        raise ServiceNotConfigured("pinecone")

    coverage_note = None
    if doc is not None:
        if doc.get("status") != "indexed" or not doc.get("vector_ids"):
            return StudyToolResponse(
                type=request.type, status="insufficient_course_content", message=UNINDEXED_DOCUMENT_MESSAGE
            )
        chunks, coverage_note = _document_chunks(settings, store, course, doc)
        groups = [_document_group(doc, chunks)] if chunks else []
    else:
        groups = _topic_groups(settings, store, course, topic or "")
    if not groups:
        message = UNINDEXED_DOCUMENT_MESSAGE if doc is not None else NO_CONTENT_MESSAGE
        return StudyToolResponse(type=request.type, status="insufficient_course_content", message=message)
    if llm is None:
        raise ServiceNotConfigured("groq")

    if request.type == "quiz":
        quiz = _generate_quiz(db, settings, llm, user, course, request, topic, doc, groups)
        return StudyToolResponse(type="quiz", status="generated", quiz=quiz, message=coverage_note)
    note = _generate_note(db, llm, user, course, request.type, topic, doc, groups, coverage_note)
    return StudyToolResponse(type=request.type, status="generated", note=note, message=coverage_note)


# ---------------------------------------------------------------- read models


def _quiz_out(doc: dict) -> QuizOut:
    """Saved quiz ko response banata hai: answer_index / model_answer / explanation nahi jate."""
    return QuizOut(
        id=str(doc["_id"]),
        course_id=str(doc["course_id"]),
        title=doc["title"],
        topic=doc.get("topic"),
        document_id=str(doc["document_id"]) if doc.get("document_id") else None,
        question_type=doc["question_type"],
        questions=[
            QuizQuestionOut(index=i, type=q["type"], question=q["question"], options=q.get("options") or [])
            for i, q in enumerate(doc["questions"])
        ],
        sources=[SourceRef(**s) for s in doc.get("sources") or []],
        created_at=doc["created_at"],
    )


def _note_out(doc: dict) -> StudyNoteOut:
    """Saved note/summary ko response banata hai."""
    return StudyNoteOut(
        id=str(doc["_id"]),
        course_id=str(doc["course_id"]),
        kind=doc["kind"],
        title=doc["title"],
        topic=doc.get("topic"),
        document_id=str(doc["document_id"]) if doc.get("document_id") else None,
        content=doc["content"],
        sources=[SourceRef(**s) for s in doc.get("sources") or []],
        coverage_note=doc.get("coverage_note"),
        created_at=doc["created_at"],
    )


def get_owned_quiz(db: Database, user_id: ObjectId, quiz_id: str) -> dict:
    """NFR-05: quiz sirf us ke maalik ko (aur sirf active course ka); warna 404."""
    not_found = AppError(404, "quiz_not_found", "This quiz was not found.")
    quiz = db.quizzes.find_one({"_id": _oid(quiz_id, not_found), "user_id": user_id})
    if quiz is None or db.courses.find_one({"_id": quiz["course_id"], "user_id": user_id, "status": "active"}) is None:
        raise not_found
    return quiz


def get_quiz(db: Database, user: dict, quiz_id: str) -> QuizOut:
    """UC-06 step 1: saved quiz kholna (answers ke baghair)."""
    return _quiz_out(get_owned_quiz(db, user["_id"], quiz_id))


def list_quizzes(db: Database, user: dict, course: dict) -> list[QuizSummary]:
    """Course ke quizzes, attempts ki ginti aur best score ke saath (naye pehle)."""
    docs = list(
        db.quizzes.find({"user_id": user["_id"], "course_id": course["_id"]})
        .sort([("created_at", -1), ("_id", -1)])
        .limit(MAX_LISTED)
    )
    summaries = []
    for d in docs:
        attempts = list(db.quiz_attempts.find({"quiz_id": d["_id"], "user_id": user["_id"]}, {"score": 1}))
        summaries.append(
            QuizSummary(
                id=str(d["_id"]),
                title=d["title"],
                topic=d.get("topic"),
                question_type=d["question_type"],
                question_count=len(d["questions"]),
                attempt_count=len(attempts),
                best_score=max((a["score"] for a in attempts), default=None),
                created_at=d["created_at"],
            )
        )
    return summaries


def list_notes(db: Database, user: dict, course: dict) -> list[StudyNoteOut]:
    """UC-07: saved notes/summaries (naye pehle)."""
    docs = (
        db.study_notes.find({"user_id": user["_id"], "course_id": course["_id"]})
        .sort([("created_at", -1), ("_id", -1)])
        .limit(MAX_LISTED)
    )
    return [_note_out(d) for d in docs]


def list_documents(db: Database, course: dict) -> list[DocumentOut]:
    """UC-05 2a / UC-07 2a: course ke indexed documents jin se quiz/summary ban sakta hai."""
    docs = db.documents.find(
        {"course_id": course["_id"], "status": "indexed"},
        {"title": 1, "source_type": 1, "mime_type": 1, "link": 1, "chunk_count": 1},
    ).sort("title", 1)
    return [
        DocumentOut(
            id=str(d["_id"]),
            title=d.get("title") or "Untitled",
            source_type=d.get("source_type"),
            mime_type=d.get("mime_type"),
            link=d.get("link"),
            chunk_count=int(d.get("chunk_count") or 0),
        )
        for d in docs
    ]


# ---------------------------------------------------------------- attempts (UC-06)


def _results(quiz: dict, answers: dict[int, AnswerIn], marks: dict[int, bool]) -> list[QuestionResult]:
    """Har sawal ka nateeja: MCQ answer key se, short answer student ke self-check se (na ho to None)."""
    results = []
    for i, q in enumerate(quiz["questions"]):
        answer = answers.get(i)
        if q["type"] == "mcq":
            choice = answer.choice_index if answer else None
            correct: bool | None = choice is not None and choice == q["answer_index"]
            results.append(
                QuestionResult(
                    index=i,
                    type="mcq",
                    question=q["question"],
                    options=q["options"],
                    your_choice_index=choice,
                    correct_index=q["answer_index"],
                    explanation=q.get("explanation", ""),
                    is_correct=correct,
                )
            )
        else:
            text = (answer.text or "").strip() if answer else ""
            if not text:
                correct = False  # khali jawab ghalat
            else:
                correct = marks.get(i)
            results.append(
                QuestionResult(
                    index=i,
                    type="short_answer",
                    question=q["question"],
                    your_text=text or None,
                    model_answer=q.get("model_answer"),
                    explanation=q.get("explanation", ""),
                    is_correct=correct,
                )
            )
    return results


def _attempt_out(attempt: dict, quiz: dict) -> AttemptOut:
    """Saved attempt ko response banata hai (yahan answer key dikhana theek hai: quiz submit ho chuka)."""
    answers = {a["index"]: AnswerIn(**a) for a in attempt["answers"]}
    marks = {int(k): v for k, v in (attempt.get("self_marks") or {}).items()}
    return AttemptOut(
        id=str(attempt["_id"]),
        quiz_id=str(quiz["_id"]),
        course_id=str(quiz["course_id"]),
        status=attempt["status"],
        score=attempt["score"],
        total=attempt["total"],
        results=_results(quiz, answers, marks),
        attempted_at=attempt["attempted_at"],
    )


def _score(results: list[QuestionResult]) -> tuple[int, str]:
    """Sahi jawabon ki ginti; koi short answer abhi self-check ka muntazir ho to status pending."""
    score = sum(1 for r in results if r.is_correct)
    pending = any(r.is_correct is None for r in results)
    return score, "pending_self_check" if pending else "scored"


def submit_attempt(db: Database, user: dict, quiz_id: str, answers: list[AnswerIn]) -> AttemptOut:
    """UC-06 steps 3-6: jawab score karke attempt save karta hai (QuizAttempt: user, course, topic, score, total)."""
    quiz = get_owned_quiz(db, user["_id"], quiz_id)
    by_index: dict[int, AnswerIn] = {}
    for answer in answers:
        if answer.index >= len(quiz["questions"]) or answer.index in by_index:
            raise AppError(400, "invalid_answers", "Some answers do not match this quiz's questions.")
        by_index[answer.index] = answer
    results = _results(quiz, by_index, {})
    score, status = _score(results)
    now = utcnow()
    attempt_id = db.quiz_attempts.insert_one(
        {
            "user_id": user["_id"],
            "course_id": quiz["course_id"],
            "quiz_id": quiz["_id"],
            "topic": quiz.get("topic") or quiz["title"],
            "answers": [a.model_dump() for a in by_index.values()],
            "self_marks": {},
            "status": status,
            "score": score,
            "total": len(quiz["questions"]),
            "attempted_at": now,
        }
    ).inserted_id
    return _attempt_out(db.quiz_attempts.find_one({"_id": attempt_id}), quiz)


def self_check(db: Database, user: dict, attempt_id: str, marks: dict[int, bool]) -> AttemptOut:
    """UC-06 assumption: student short answers ko model answer se mila kar mark karta hai; score update."""
    not_found = AppError(404, "attempt_not_found", "This quiz attempt was not found.")
    attempt = db.quiz_attempts.find_one({"_id": _oid(attempt_id, not_found), "user_id": user["_id"]})
    if attempt is None:
        raise not_found
    quiz = get_owned_quiz(db, user["_id"], str(attempt["quiz_id"]))
    if attempt["status"] != "pending_self_check":
        raise AppError(409, "attempt_already_scored", "This attempt has already been scored.")
    answered = {a["index"] for a in attempt["answers"] if (a.get("text") or "").strip()}
    short = {i for i, q in enumerate(quiz["questions"]) if q["type"] == "short_answer"} & answered
    if set(marks) != short:
        raise AppError(400, "invalid_self_check", "Mark each of your short answers as correct or not.")
    answers = {a["index"]: AnswerIn(**a) for a in attempt["answers"]}
    score, status = _score(_results(quiz, answers, marks))
    db.quiz_attempts.update_one(
        {"_id": attempt["_id"]},
        {"$set": {"self_marks": {str(k): v for k, v in marks.items()}, "score": score, "status": status}},
    )
    return _attempt_out(db.quiz_attempts.find_one({"_id": attempt["_id"]}), quiz)


def delete_study_data(ctx: DeletionContext) -> None:
    """FR-004: user ke quizzes, quiz attempts aur notes/summaries mitata hai."""
    ctx.db.quiz_attempts.delete_many({"user_id": ctx.user_id})
    ctx.db.quizzes.delete_many({"user_id": ctx.user_id})
    ctx.db.study_notes.delete_many({"user_id": ctx.user_id})


register_data_step(DeletionStep("study_tools", delete_study_data))
