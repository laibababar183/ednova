"""Course chat: Algorithm 1 (course-grounded RAG) and chat history (FR-006, FR-007, UC-04, BR-04, NFR-05).

Flow (matches SRS Figure 4.3, sequence diagram for UC-04):
1. The route has already checked the session and course ownership (403 for another user's course).
2. Empty question -> 400 without any retrieval or LLM call (UT-03).
3. Search only this course's namespace (BR-04, UT-04) with the question (plus the previous one).
3a. Algorithm 1 addition, approved by the user: if no chunk passes the threshold, one short LLM call
    rewrites the question into an English search query (Roman Urdu / mixed questions), counted in the
    chat rate limit. It is used only for one more search in the same namespace; it is never shown or saved.
    Still nothing above the threshold, or the rewrite fails -> the "insufficient course content" answer,
    without the answer LLM call (BR-04).
4. Otherwise the LLM answers from the numbered excerpts; the turn is saved with its sources.
Decided addition: the insufficient-content turn is also saved, so history stays complete (UC-04 postcondition).
"""

import logging
import re
from datetime import datetime, timedelta

from bson import ObjectId
from bson.errors import InvalidId
from pymongo.database import Database

from app.ai import rag
from app.core.config import Settings
from app.core.db import as_utc, utcnow
from app.core.errors import AppError, ServiceNotConfigured
from app.core.rate_limit import check_rate_limit
from app.integrations.llm import ChatTurn, LLMClient, LLMError
from app.integrations.vector_store import VectorMatch, VectorStore, VectorStoreError, course_namespace
from app.models.chat import (
    ANSWERED,
    INSUFFICIENT,
    MAX_QUESTION_CHARS,
    ChatHistoryResponse,
    ChatMessageOut,
    ChatResponse,
    ChatSessionOut,
    SourceRef,
)
from app.services.account_deletion import DeletionContext, DeletionStep, register_data_step

logger = logging.getLogger("ednova")

SESSION_TITLE_CHARS = 80
MAX_SEARCH_CHARS = 100
MAX_SESSIONS_LISTED = 50


def validate_question(question: str) -> str:
    """UT-03: khali ya sirf spaces wala sawal 400; bohat lamba sawal bhi 400 (input wapas nahi dikhate)."""
    text = (question or "").strip()
    if not text:
        raise AppError(400, "empty_question", "Please enter a question.")
    if len(text) > MAX_QUESTION_CHARS:
        raise AppError(400, "question_too_long", f"Please keep your question under {MAX_QUESTION_CHARS} characters.")
    return text


def _object_id(value: str, error: AppError) -> ObjectId:
    """String ko ObjectId banata hai; ghalat ho to diya hua error."""
    try:
        return ObjectId(value)
    except (InvalidId, TypeError) as exc:
        raise error from exc


def get_owned_session(db: Database, user_id: ObjectId, course_id: ObjectId, session_id: str) -> dict:
    """FR-007, NFR-05: session sirf isi user aur isi course ka ho; warna 404 (doosre ka session nazar nahi aata)."""
    not_found = AppError(404, "chat_session_not_found", "This conversation was not found.")
    session = db.chat_sessions.find_one(
        {"_id": _object_id(session_id, not_found), "user_id": user_id, "course_id": course_id}
    )
    if session is None:
        raise not_found
    return session


def _history(db: Database, session: dict | None, turns: int) -> list[dict]:
    """Session ke aakhri `turns` messages purane se naye ki tarteeb mein."""
    if session is None or turns <= 0:
        return []
    recent = list(
        db.chat_messages.find({"session_id": session["_id"]}).sort([("created_at", -1), ("_id", -1)]).limit(turns)
    )
    return list(reversed(recent))


def _source_refs(groups: list[rag.SourceGroup], cited: set[int]) -> list[SourceRef]:
    """Prompt ke source groups ko response ke SourceRef banata hai."""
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


def _next_message_time(db: Database, user_id: ObjectId, course_id: ObjectId) -> datetime:
    """Naye turn ka waqt: abhi, lekin is course ki history ke aakhri message ke baad (Mongo ms precision).

    Do turns 1 ms ke andar save hon to bhi FR-007 history ki tarteeb sahi rehti hai.
    """
    now = utcnow()
    latest = db.chat_messages.find_one({"user_id": user_id, "course_id": course_id}, sort=[("created_at", -1)])
    if latest is not None:
        last = as_utc(latest["created_at"])
        if last >= now:
            now = last + timedelta(milliseconds=1)
    return now


def _save_turn(
    db: Database,
    user_id: ObjectId,
    course_id: ObjectId,
    session: dict | None,
    question: str,
    answer: str,
    status: str,
    sources: list[SourceRef],
) -> tuple[ObjectId, ObjectId, ObjectId]:
    """Algorithm 1 step 8: sawal aur jawab user/course ki history mein; naya session ho to banta hai."""
    now = _next_message_time(db, user_id, course_id)
    if session is None:
        title = question if len(question) <= SESSION_TITLE_CHARS else question[: SESSION_TITLE_CHARS - 1] + "…"
        session_id = db.chat_sessions.insert_one(
            {
                "user_id": user_id,
                "course_id": course_id,
                "title": title,
                "message_count": 0,
                "created_at": now,
                "updated_at": now,
            }
        ).inserted_id
    else:
        session_id = session["_id"]
    base = {"session_id": session_id, "user_id": user_id, "course_id": course_id}
    question_id = db.chat_messages.insert_one(
        {**base, "role": "user", "content": question, "created_at": now}
    ).inserted_id
    answer_id = db.chat_messages.insert_one(
        {
            **base,
            "role": "assistant",
            "content": answer,
            "status": status,
            "sources": [s.model_dump() for s in sources],
            "created_at": now + timedelta(milliseconds=1),  # Mongo ms precision: jawab hamesha sawal ke baad
        }
    ).inserted_id
    db.chat_sessions.update_one({"_id": session_id}, {"$set": {"updated_at": now}, "$inc": {"message_count": 2}})
    return session_id, question_id, answer_id


def ask_question(
    db: Database,
    settings: Settings,
    store: VectorStore | None,
    llm: LLMClient | None,
    user: dict,
    course: dict,
    question: str,
    session_id: str | None,
) -> ChatResponse:
    """Algorithm 1 / UC-04: course ke material se grounded jawab, ya 'insufficient course content'."""
    text = validate_question(question)
    session = get_owned_session(db, user["_id"], course["_id"], session_id) if session_id else None
    if store is None:
        raise ServiceNotConfigured("pinecone")

    history = _history(db, session, settings.chat_history_turns)
    previous_question = next((m["content"] for m in reversed(history) if m["role"] == "user"), None)
    namespace = course_namespace(str(course["_id"]))
    relevant = _search(store, settings, course, namespace, rag.retrieval_query(text, previous_question), "question")
    if not relevant and llm is not None and settings.chat_query_rewrite:
        relevant = _search_with_rewrite(db, settings, store, llm, user, course, namespace, text, previous_question)
    if not relevant:
        status, answer, sources = INSUFFICIENT, rag.INSUFFICIENT_ANSWER, []
    else:
        if llm is None:
            raise ServiceNotConfigured("groq")
        groups = rag.group_sources(relevant)
        turns = [ChatTurn(m["role"], m["content"]) for m in history]
        system, prompt_turns = rag.answer_prompt(course.get("name", "this course"), text, groups, turns)
        try:
            # User ki pasand: jawab saade text mein (Markdown ke #, *, --- nahi)
            answer = rag.plain_answer(llm.complete(system, prompt_turns))
        except LLMError as exc:
            # UC-04 exception: AI timeout/failure -> error with retry; turn save nahi hota
            raise AppError(502, "ai_unavailable", "The AI assistant is not responding. Please try again.") from exc
        status = ANSWERED
        sources = _source_refs(groups, rag.cited_indexes(answer, len(groups)))

    sid, qid, aid = _save_turn(db, user["_id"], course["_id"], session, text, answer, status, sources)
    return ChatResponse(
        session_id=str(sid),
        status=status,
        answer=answer,
        sources=sources,
        question_message_id=str(qid),
        answer_message_id=str(aid),
        sync_status=course.get("sync_status", "pending"),
        last_synced_at=course.get("last_synced_at"),
    )


def _search(
    store: VectorStore, settings: Settings, course: dict, namespace: str, query: str, stage: str
) -> list[VectorMatch]:
    """Algorithm 1 step 3-4: sirf is course ke namespace mein search, threshold paar karne wale chunks."""
    try:
        matches = store.query(namespace, store.embed_query(query), settings.rag_top_k)  # BR-04: sirf ye course
    except VectorStoreError as exc:
        raise AppError(
            502, "retrieval_unavailable", "Course search is not available right now. Please try again."
        ) from exc
    relevant = rag.relevant_matches(matches, settings.rag_min_score)
    # SEC-03: retrieval IDs aur status log hote hain, sawal/prompt/query ka text nahi
    logger.info(
        "chat retrieval stage=%s course=%s matches=%d relevant=%d ids=%s",
        stage,
        course["_id"],
        len(matches),
        len(relevant),
        [m.id for m in relevant],
    )
    return relevant


def _search_with_rewrite(
    db: Database,
    settings: Settings,
    store: VectorStore,
    llm: LLMClient,
    user: dict,
    course: dict,
    namespace: str,
    question: str,
    previous_question: str | None,
) -> list[VectorMatch]:
    """Algorithm 1 addition (user approved): sawal ko English search query bana kar ek dafa dobara search.

    Rewrite call chat rate limit mein ginti hoti hai (had se zyada -> 429). Rewrite fail/timeout ya khali ho
    to [] (graceful insufficient). Query sirf search ke liye hai: na user ko dikhti hai na save hoti hai.
    """
    check_rate_limit(db, "chat", user["_id"], settings.chat_rate_per_minute)
    system, turns = rag.rewrite_prompt(question, previous_question)
    try:
        query = rag.clean_search_query(llm.complete(system, turns, rag.REWRITE_MAX_TOKENS))
    except LLMError as exc:
        logger.warning("chat query rewrite failed course=%s kind=%s", course["_id"], exc.kind)
        return []
    if not query:
        logger.warning("chat query rewrite empty course=%s", course["_id"])
        return []
    return _search(store, settings, course, namespace, query, "rewrite")


def _message_out(doc: dict) -> ChatMessageOut:
    """MongoDB message ko response model banata hai; assistant ka jawab saade text mein."""
    return ChatMessageOut(
        id=str(doc["_id"]),
        session_id=str(doc["session_id"]),
        role=doc["role"],
        # Purane jawab (saada-text rule se pehle save hue) bhi dikhate waqt saaf hote hain
        content=rag.plain_answer(doc["content"]) if doc["role"] == "assistant" else doc["content"],
        status=doc.get("status"),
        sources=[SourceRef(**s) for s in doc.get("sources") or []],
        created_at=doc["created_at"],
    )


def chat_history(
    db: Database,
    user: dict,
    course: dict,
    session_id: str | None,
    page: int,
    limit: int,
    search: str | None,
) -> ChatHistoryResponse:
    """API-07 / FR-007: is user aur course ke messages, purane se naye, page/limit aur search ke saath."""
    query: dict = {"user_id": user["_id"], "course_id": course["_id"]}
    if session_id:
        query["session_id"] = get_owned_session(db, user["_id"], course["_id"], session_id)["_id"]
    term = (search or "").strip()
    if term:
        if len(term) > MAX_SEARCH_CHARS:
            raise AppError(400, "search_too_long", f"Please keep the search under {MAX_SEARCH_CHARS} characters.")
        query["content"] = {"$regex": re.escape(term), "$options": "i"}  # user ka text pattern nahi banta
    total = db.chat_messages.count_documents(query)
    docs = db.chat_messages.find(query).sort([("created_at", 1), ("_id", 1)]).skip((page - 1) * limit).limit(limit)
    messages = [_message_out(d) for d in docs]
    return ChatHistoryResponse(messages=messages, page=page, limit=limit, total=total, has_more=page * limit < total)


def list_sessions(db: Database, user: dict, course: dict) -> list[ChatSessionOut]:
    """FR-007: is course ke conversation threads, naye pehle."""
    docs = (
        db.chat_sessions.find({"user_id": user["_id"], "course_id": course["_id"]})
        .sort([("updated_at", -1), ("_id", -1)])
        .limit(MAX_SESSIONS_LISTED)
    )
    return [
        ChatSessionOut(
            id=str(d["_id"]),
            title=d.get("title", "Conversation"),
            message_count=int(d.get("message_count", 0)),
            created_at=d["created_at"],
            updated_at=d["updated_at"],
        )
        for d in docs
    ]


def delete_chat_history(ctx: DeletionContext) -> None:
    """FR-004 / FR-007: user ki saari chat history (sessions + messages) mitata hai."""
    ctx.db.chat_messages.delete_many({"user_id": ctx.user_id})
    ctx.db.chat_sessions.delete_many({"user_id": ctx.user_id})


register_data_step(DeletionStep("chat_history", delete_chat_history))
